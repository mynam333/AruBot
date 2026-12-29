# Desktop and Warudo WebSocket authentication

Long-lived API keys should not be placed in WebSocket URLs because URLs can be retained by proxies, diagnostics, and process logs. New desktop and Warudo clients use a short-lived, single-use ticket instead.

1. Send `POST /api/apikey/ws-ticket` with the scoped API key in `Authorization: Bearer <API_KEY>` and JSON body `{ "scope": "desktop" }` or `{ "scope": "warudo" }`.
2. Use the returned ticket within 30 seconds at `/api/desktop/ws?ticket=<TICKET>` or `/api/warudo/ws?ticket=<TICKET>`.
3. The server atomically marks the ticket consumed. A replay, expired ticket, or ticket issued for the other scope is rejected.

The previous `?token=<API_KEY>` transport remains enabled only for existing client compatibility. After every deployed client uses tickets, set `ARUBOT_ALLOW_LEGACY_WS_QUERY_API_KEY=false`. API keys remain scoped, expiring, revocable, and stored by hash.

This mechanism is unrelated to the required CHZZK `socket.io-client@2.0.3` compatibility exception.

## Warudo Playground v2

1. Move old AruBot scripts (including `BackendClient.cs` and the three AruBot nodes) and any duplicate `AruBotMod.warudo` outside the Warudo data folder. Keep a backup. Do not remove unrelated scripts or plugin settings.
2. Download [AruBot.cs](https://arubot.yuaru.com/warudo/AruBot.cs) from [방송 자동화 → Warudo](https://arubot.yuaru.com/automations?tab=warudo). Place the single file in the data folder's `Playground` directory. No Electron app, local callback, or inbound port is needed.
3. As the channel owner, issue a dedicated key, paste it into the AruBot plugin and turn on integration. The key is displayed once and expires after 90 days. Keep the settings window off stream. Only enable points access if using the points nodes; it permits reading, adding, subtracting and setting viewer balances.
4. Add **아루봇 명령어 수신** to the active Warudo blueprint. Set **트리거 이름** to `인사`, enable **명시적 Warudo 트리거만**, and connect `OnCommand` to the effect. A blank filter with the toggle off receives all compatible commands. Multiple nodes share one subscription. Connection status indicates transport availability, not confirmation that an effect ran.
5. In AruBot, put `${warudo::인사}` in a command response, or select **연동 → Warudo 실행** in an action blueprint. Command arguments are split on whitespace unless overridden with `${warudo::인사::왼쪽::3}`. Blueprint arguments are one per line and may use placeholders such as `{user.username}`. Trigger names are literal and case-sensitive. Use simulation for a preview, or a connected test to actually send the event.

The socket uses a one-time ticket and application heartbeats. If unavailable, the plugin temporarily polls with an Authorization header. Explicit effects are live-only: an offline recipient does not get a delayed effect on reconnect. The existing node identifiers and `Command`, `Args`, `UserId`, `Username` outputs are retained.
