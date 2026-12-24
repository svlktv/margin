# Web Mode

Run anytype-ts in a browser without Electron for development and testing.

## Hosted Margin

Copied object and message links use the current origin and the object's layout route. Space invitations carry their parameters in the URL fragment. The app clears the fragment and sends the invitation to the in-memory router on startup. Keep invitation parameters out of persisted redirects and browser history.

Hosted help opens the Service Desk guide or a new request. To check responsive layout, clear browser emulation after each viewport test and verify the full window with the queue and reply controls visible.

## Quick Start

```bash
# Start web mode (automatically starts anytypeHelper and opens browser)
bun run start:web
```

That's it! The script will:
1. Start `anytypeHelper` with gRPC-web proxy (auto-assigned ports)
2. Start the Vite dev server
3. Open your browser with the correct URL

## Using External Server

If you're running `anytypeHelper` separately (e.g., for debugging):

```bash
# Use an external gRPC-web server
ANYTYPE_USE_SIDE_SERVER=http://127.0.0.1:31008 bun run start:web
```

## Environment Variables

| Variable                   | Description                        | Default                           |
|----------------------------|------------------------------------|-----------------------------------|
| `ANYTYPE_USE_SIDE_SERVER`  | External gRPC-web server URL       | (starts anytypeHelper)            |
| `WEB_PORT`                 | Dev server port                    | `9090`                            |
| `WEB_DATA_PATH`            | Data storage path for backend      | OS app data (see below)           |

**Default data paths by OS:**
- **macOS**: `~/Library/Application Support/anytype/data`
- **Windows**: `%APPDATA%/anytype/data`
- **Linux**: `~/.config/anytype/data`

## Key Files

| File | Purpose |
|------|---------|
| `electronMock.ts` | Mock implementation of Electron API for browser environment |
| `routeSync.ts` | Syncs memory history with browser URL. Skips intermediate routes (`/main/blank`, `/main/void`), handles cross-space navigation with `replaceState`, blocks browser back after logout |

## Architecture

```
Browser (localhost:9090)
    |
    +-- React App (entry.web.tsx)
    |       |
    |       +-- electronMock.ts (mocks Electron API)
    |
    +-- gRPC-web --> anytypeHelper (auto-assigned port)
```

## URL Parameters

The browser URL accepts these parameters (auto-configured by start script):

| Parameter   | Description                          |
|-------------|--------------------------------------|
| `server`    | gRPC-web proxy address               |
| `dataPath`  | Data storage path for backend        |

## File Uploads

In web mode, file uploads work via the dev server middleware:

1. Browser selects file via `showOpenDialog`
2. File content is read as base64
3. POST to `/api/web-upload` endpoint
4. Dev server writes file to temp directory
5. Real filesystem path returned to app
6. Backend reads file from that path

## Limitations

- Some Electron-specific features are mocked/no-op
- File system operations go through temp directory proxy
- No native OS integrations (tray, menu bar, etc.)

### Общие пространства

Владелец команды регистрирует основное пространство через `/common-space`, дополнительные через `/common-spaces`. Клиенты получают обе группы через GET `/common-space`. В локальном списке хранятся только идентификаторы. Права новых участников задаёт приглашение Heart, индивидуальные права меняются в списке участников. Назначения в Service Desk хранятся отдельно в `/queues`.
