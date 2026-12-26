# Settings

`settings.json` sets the default model, compaction, retries, the network, and the shell. Preferences in the app's **Settings** screen, such as appearance and font sizes, belong to each browser or desktop app, not to this file.

## Where the files are

- `~/.supernova/settings.json` applies everywhere.
- `<project>/.supernova/settings.json` applies to one project. It overrides the global file key by key, inside groups too.

Both files can contain `//` comments and trailing commas. Unknown keys are ignored.

## When changes apply

Changes apply to the next turn of every open session, except:

- `httpProxy` and `httpIdleTimeoutMs` apply after you restart Supernova.
- `shellPath` applies to sessions you open afterwards.

If an edit breaks the file, Supernova keeps using the last valid version and reports the error. If the global file is invalid when Supernova starts, Supernova doesn't start, and the error names the setting.

## Example

```json
{
  "defaultProvider": "anthropic",
  "defaultModel": "claude-sonnet-4-5",
  "defaultThinkingLevel": "medium",
  "compaction": {"reserveTokens": 32000},
  "retry": {"maxRetries": 5}
}
```

## Models

| Setting                | Type                                                        | Default        | Meaning                                                                                                               |
| ---------------------- | ----------------------------------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------- |
| `defaultProvider`      | string                                                      | none           | The provider a new session starts with.                                                                               |
| `defaultModel`         | string                                                      | none           | The model a new session starts with, by its id.                                                                       |
| `defaultThinkingLevel` | `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max` | none           | The thinking level a new session starts with.                                                                         |
| `modelThinkingLevels`  | object                                                      | none           | A thinking level per model, keyed `"provider/modelId"`, used over `defaultThinkingLevel` when that model is selected. |
| `thinkingBudgets`      | object with `minimal`, `low`, `medium`, `high`              | the provider's | Token budgets for each thinking level, on providers that take a token budget.                                         |

## Compaction

When a conversation nears the model's context window, Supernova summarizes the older part of it.

| Setting                       | Type        | Default | Meaning                                                                                         |
| ----------------------------- | ----------- | ------- | ----------------------------------------------------------------------------------------------- |
| `compaction.enabled`          | boolean     | `true`  | Compact automatically. A manual compaction works either way.                                    |
| `compaction.reserveTokens`    | integer ≥ 1 | `16384` | Room kept free for the answer: compaction runs once the context is above the window minus this. |
| `compaction.keepRecentTokens` | integer ≥ 1 | `20000` | About how much recent context a summary keeps word for word.                                    |

## Retries

| Setting                          | Type        | Default             | Meaning                                                          |
| -------------------------------- | ----------- | ------------------- | ---------------------------------------------------------------- |
| `retry.enabled`                  | boolean     | `true`              | Retry a failed model request.                                    |
| `retry.maxRetries`               | integer ≥ 0 | `3`                 | How many times a turn's request is retried.                      |
| `retry.baseDelayMs`              | integer ≥ 0 | `2000`              | The delay before the first retry, doubled for each one after it. |
| `retry.maxAgentDelayMs`          | integer ≥ 0 | `60000`             | The longest delay between retries.                               |
| `retry.provider.timeoutMs`       | integer ≥ 1 | `httpIdleTimeoutMs` | How long one request may stay silent before it fails.            |
| `retry.provider.maxRetries`      | integer ≥ 0 | the provider's      | Retries the provider's own client makes inside one request.      |
| `retry.provider.maxRetryDelayMs` | integer ≥ 0 | `60000`             | The longest delay a provider may ask for before a retry.         |

## Network

| Setting                     | Type                                             | Default        | Meaning                                                                                     |
| --------------------------- | ------------------------------------------------ | -------------- | ------------------------------------------------------------------------------------------- |
| `transport`                 | `sse`, `websocket`, `websocket-cached` or `auto` | `auto`         | How streams reach providers that offer more than one transport.                             |
| `httpProxy`                 | string                                           | none           | A proxy for every request the server makes. `HTTP_PROXY` and `HTTPS_PROXY` take precedence. |
| `httpIdleTimeoutMs`         | milliseconds, or `"disabled"`                    | `300000`       | How long an HTTP connection may stay silent.                                                |
| `websocketConnectTimeoutMs` | milliseconds, or `"disabled"`                    | the provider's | How long opening a WebSocket may take.                                                      |

## Code mode

`codemode` (boolean, default `true`) lets the agent run JavaScript that calls several tools and returns selected output. Set it to `false` to disable scripts from the next turn. The regular coding tools remain available.

Expand a script in the conversation to inspect its code, calls and output. After it finishes, individual calls keep argument previews and errors, not their full results. Scripts can store values for later scripts in the same conversation. Undo and redo restore those values without changing files. A fork copies the conversation history but starts with empty script storage.

The JavaScript sandbox has no direct access to your system. Its tools, including shell commands, have the same access as when the agent calls them directly.

## Shell and images

| Setting              | Type    | Default          | Meaning                                                                     |
| -------------------- | ------- | ---------------- | --------------------------------------------------------------------------- |
| `shellPath`          | string  | the system shell | The shell the agent's `bash` tool runs.                                     |
| `shellCommandPrefix` | string  | none             | Lines run before each of the agent's commands, such as `source ~/.profile`. |
| `images.autoResize`  | boolean | `true`           | Shrink attached images to fit the model's limits.                           |
