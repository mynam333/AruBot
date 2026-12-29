// AruBot for Warudo Playground. Install this file only; remove older duplicate scripts/mods first.
using System;
using System.Collections.Concurrent;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using UnityEngine;
using Warudo.Core;
using Warudo.Core.Attributes;
using Warudo.Core.Graphs;
using Warudo.Core.Plugins;
using AruBot.Nodes;

[PluginType(Id = "yuaru.arubot", Name = "아루봇 플러그인", Version = "2.0.0", Author = "유아루",
    Description = "아루봇 서버에 직접 연결합니다.", SupportUrl = "https://arubot.yuaru.com/automations?tab=warudo",
    NodeTypes = new [] { typeof(AruCommandWebhookNode), typeof(AruPointsQueryNode), typeof(AruPointsAdjustNode) })]
public class AruBotMod : Plugin {
    public static AruBotMod Instance;
    [DataInput, Label("아루봇 전용 키")] public string ApiKey = "";
    [DataInput, Label("WARUDO 연동 사용")] public bool EnableWarudoIntegration = false;
    [Trigger, Label("연결 페이지 열기")]
    public void TriggerGetAruBotAPIKey() { Application.OpenURL("https://arubot.yuaru.com/automations?tab=warudo"); }

    internal const string BaseUrl = "https://arubotapi.yuaru.com";
    internal static readonly HttpClient Http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false }) {
        Timeout = TimeSpan.FromSeconds(35)
    };
    internal static HttpRequestMessage Request(string path, string key, object body = null) {
        var req = new HttpRequestMessage(body == null ? HttpMethod.Get : HttpMethod.Post, BaseUrl + path);
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", key);
        if (body != null) req.Content = new StringContent(JsonConvert.SerializeObject(body), Encoding.UTF8, "application/json");
        return req;
    }

    internal class Message {
        public string command;
        public string[] args;
        public string userId;
        public string username;
        public bool @explicit;
    }
    private class Envelope { public Message eventData; public Message @event; }
    private class Ticket { public string ticket; }
    internal static event Action<Message> Received;
    private CancellationTokenSource lifetime;
    private string activeKey;
    private ConcurrentQueue<Message> incoming;
    private volatile string status = "";
    private string reported = "";

    protected override void OnCreate() {
        base.OnCreate();
        Instance = this;
    }
    protected override void OnDestroy() {
        Stop();
        if (Instance == this) Instance = null;
        base.OnDestroy();
    }
    private void Stop() {
        lifetime?.Cancel();
        lifetime?.Dispose();
        lifetime = null;
        incoming = null;
        activeKey = null;
    }
    public override void OnUpdate() {
        base.OnUpdate();
        var key = EnableWarudoIntegration && Received != null ? (ApiKey ?? "").Trim() : "";
        if (key != (activeKey ?? "")) {
            Stop();
            if (key.Length == 0) return;
            activeKey = key;
            lifetime = new CancellationTokenSource();
            var ct = lifetime.Token;
            var messages = incoming = new ConcurrentQueue<Message>();
            _ = Task.Run(() => ConnectLoop(key, messages, ct), ct);
        }
        if (reported != status) { reported = status; Debug.Log("[AruBot] " + reported); }
        // Warudo ports must be read and invoked on Unity's main thread.
        if (incoming == null || !incoming.TryDequeue(out var message) || Received == null) return;
        foreach (Action<Message> listener in Received.GetInvocationList()) {
            try { listener(message); } catch (Exception ex) { Debug.LogWarning("[AruBot] " + ex.GetType().Name); }
        }
    }
    private static void Accept(string json, ConcurrentQueue<Message> messages) {
        var envelope = JsonConvert.DeserializeObject<Envelope>(json);
        var item = envelope?.eventData ?? envelope?.@event;
        if (!string.IsNullOrWhiteSpace(item?.command) && messages.Count < 128) messages.Enqueue(item);
    }
    private async Task ConnectLoop(string key, ConcurrentQueue<Message> messages, CancellationToken ct) {
        int delay = 1000;
        while (!ct.IsCancellationRequested) {
            try {
                status = "서버 연결 중";
                using (var request = Request("/api/apikey/ws-ticket", key, new { scope = "warudo" }))
                using (var response = await Http.SendAsync(request, ct)) {
                    if ((int)response.StatusCode == 401 || (int)response.StatusCode == 403) {
                        status = "연결 키가 만료되었거나 유효하지 않습니다.";
                        await Task.Delay(30000, ct);
                        continue;
                    }
                    response.EnsureSuccessStatusCode();
                    var ticket = JsonConvert.DeserializeObject<Ticket>(await response.Content.ReadAsStringAsync())?.ticket;
                    if (string.IsNullOrEmpty(ticket)) throw new InvalidOperationException();
                    using (var ws = new ClientWebSocket())
                    using (var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct)) {
                        deadline.CancelAfter(12000);
                        var url = new Uri("wss://arubotapi.yuaru.com/api/warudo/ws?ticket=" + Uri.EscapeDataString(ticket) + "&v=2");
                        await ws.ConnectAsync(url, deadline.Token);
                        var bytes = new byte[65536];
                        while (!ct.IsCancellationRequested && ws.State == WebSocketState.Open) {
                            deadline.CancelAfter(45000);
                            int length = 0;
                            WebSocketReceiveResult frame;
                            do {
                                if (length == bytes.Length) throw new InvalidOperationException();
                                frame = await ws.ReceiveAsync(new ArraySegment<byte>(bytes, length, bytes.Length - length), deadline.Token);
                                if (frame.MessageType == WebSocketMessageType.Close) throw new InvalidOperationException();
                                length += frame.Count;
                            } while (!frame.EndOfMessage);
                            if (frame.MessageType != WebSocketMessageType.Text) continue;
                            Accept(Encoding.UTF8.GetString(bytes, 0, length), messages);
                            status = "Warudo 연결됨";
                            delay = 1000;
                        }
                    }
                }
            } catch (Exception) {
                if (ct.IsCancellationRequested) return;
                status = "서버 연결 복구 중";
                try {
                    // Keep receiving during WebSocket outages, then obtain a fresh single-use ticket.
                    using (var req = Request("/api/warudo/events/next?timeout=25000&live=1", key))
                    using (var res = await Http.SendAsync(req, ct)) {
                        res.EnsureSuccessStatusCode();
                        Accept(await res.Content.ReadAsStringAsync(), messages);
                        delay = 1000;
                    }
                } catch (Exception) {
                    if (ct.IsCancellationRequested) return;
                    await Task.Delay(delay, ct);
                    delay = Math.Min(delay * 2, 30000);
                }
            }
        }
    }
}

namespace AruBot.Nodes {
    [NodeType(Id = "yuaru.arubot.command_direct", Title = "아루봇 명령어 수신", Category = "AruBot")]
    public class AruCommandWebhookNode : Node {
        [DataInput, Label("트리거 이름 (비우면 전체)")] public string TriggerName = "";
        [DataInput, Label("명시적 Warudo 트리거만")] public bool ExplicitOnly = false;
        [FlowOutput] public Continuation OnCommand;
        private AruBotMod.Message last;
        [DataOutput] public string Command() => last?.command ?? "";
        [DataOutput] public string[] Args() => last?.args ?? Array.Empty<string>();
        [DataOutput] public string UserId() => last?.userId ?? "";
        [DataOutput] public string Username() => last?.username ?? "";
        protected override void OnCreate() { base.OnCreate(); AruBotMod.Received += Receive; }
        protected override void OnDestroy() { AruBotMod.Received -= Receive; base.OnDestroy(); }
        private void Receive(AruBotMod.Message message) {
            if (ExplicitOnly && !message.@explicit) return;
            var filter = (TriggerName ?? "").Trim();
            if (filter.Length != 0 && filter != message.command) return;
            last = message;
            InvokeFlow(nameof(OnCommand));
        }
    }

    public enum PointsAdjustMode { Add, Subtract, Set }
    internal class Balance { public string username; public int points; }
    internal static class PointApi {
        internal static async Task<Balance> Call(string uid, string action, object body = null) {
            var plugin = AruBotMod.Instance;
            if (string.IsNullOrWhiteSpace(uid)) throw new Exception("UserId가 비어 있습니다.");
            if (plugin == null || !plugin.EnableWarudoIntegration || string.IsNullOrWhiteSpace(plugin.ApiKey))
                throw new Exception("아루봇 연결을 확인하세요.");
            var key = plugin.ApiKey.Trim();
            using (var req = AruBotMod.Request("/api/channelpoints/" + action, key, body))
            using (var res = await AruBotMod.Http.SendAsync(req)) {
                if ((int)res.StatusCode == 401 || (int)res.StatusCode == 403) throw new Exception("키 또는 포인트 권한을 확인하세요.");
                if (!res.IsSuccessStatusCode) throw new Exception("포인트 요청 실패: " + (int)res.StatusCode);
                if (body != null) return null;
                return JsonConvert.DeserializeObject<Balance>(await res.Content.ReadAsStringAsync());
            }
        }
    }

    [NodeType(Id = "yuaru.arubot.points_query", Title = "아루봇 포인트 조회", Category = "AruBot")]
    public class AruPointsQueryNode : Node {
        [DataInput] public string UserId;
        [FlowInput] public Continuation In() { RunAsync((UserId ?? "").Trim()); return null; }
        [FlowOutput] public Continuation Out;
        private string uid, error;
        private bool destroyed;
        protected override void OnDestroy() { destroyed = true; base.OnDestroy(); }
        private Balance result;
        [DataOutput] public bool Success() => result != null;
        [DataOutput] public string Error() => error ?? "";
        [DataOutput] public int Points() => result?.points ?? 0;
        [DataOutput, Label("User ID")] public string UserId2() => uid ?? "";
        [DataOutput] public string Username() => result?.username ?? "";
        private async void RunAsync(string id) {
            try {
                result = await PointApi.Call(id, "get?userId=" + Uri.EscapeDataString(id));
                error = null;
            } catch (Exception e) { result = null; error = e.Message; }
            uid = id;
            if (!destroyed) InvokeFlow(nameof(Out));
        }
    }

    [NodeType(Id = "yuaru.arubot.points_adjust", Title = "아루봇 포인트 조절", Category = "AruBot")]
    public class AruPointsAdjustNode : Node {
        [DataInput] public PointsAdjustMode Mode;
        [DataInput] public int Amount = 1;
        [DataInput] public string UserId;
        [DataInput] public string Username;
        [FlowInput] public Continuation In() { RunAsync(); return null; }
        [FlowOutput] public Continuation Out;
        private bool success, destroyed;
        protected override void OnDestroy() { destroyed = true; base.OnDestroy(); }
        private string error;
        [DataOutput] public bool Success() => success;
        [DataOutput] public string Error() => error ?? "";
        private async void RunAsync() {
            var userId = (UserId ?? "").Trim();
            var username = Username;
            try {
                if (Mode == PointsAdjustMode.Set)
                    await PointApi.Call(userId, "set", new { userId, username, points = Amount });
                else
                    await PointApi.Call(userId, "incr", new { userId, username, delta = Mode == PointsAdjustMode.Subtract ? checked(-Amount) : Amount });
                success = true;
                error = null;
            } catch (Exception e) { success = false; error = e.Message; }
            if (!destroyed) InvokeFlow(nameof(Out));
        }
    }
}
