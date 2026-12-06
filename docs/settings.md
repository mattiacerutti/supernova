# Settings

`settings.json` controls how Supernova runs agents: the default model, compaction, retries, the network and the shell.

The format of this file is borrowed from [Pi](https://pi.dev), whose team designed it well. It is Supernova's own file, though: keys may change or drift from Pi's over time. Rely on this page, not on Pi's documentation, and don't assume a setting that works in Pi works here.

## Files

- `~/.supernova/settings.json`: the global settings.
- `<project>/.supernova/settings.json`: a project's settings. They override the global ones key by key, inside groups too: a project that sets `compaction.reserveTokens` keeps the global `compaction.enabled`.

Both files may contain `//` comments and trailing commas. Keys Supernova doesn't read are ignored. `steeringMode` and `followUpMode` (`all` or `one-at-a-time`) are accepted but have no effect yet: Supernova doesn't queue messages sent during a turn.

## When a change applies

A change applies to the next turn of every open session, without reopening it, except:

- `httpProxy` and `httpIdleTimeoutMs` apply after restarting the server.
- `shellPath` applies when a session opens.

If an edit breaks a file, by its syntax or by a wrong type, Supernova keeps the last settings it read and logs the error. A global file that is invalid when the server starts stops the start, and the error names the setting.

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

When a conversation nears the model's context window, Supernova summarizes its older part.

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

## Shell and images

| Setting              | Type    | Default          | Meaning                                                                     |
| -------------------- | ------- | ---------------- | --------------------------------------------------------------------------- |
| `shellPath`          | string  | the system shell | The shell the agent's `bash` tool runs.                                     |
| `shellCommandPrefix` | string  | none             | Lines run before each of the agent's commands, such as `source ~/.profile`. |
| `images.autoResize`  | boolean | `true`           | Shrink attached images to fit the model's limits.                           |

## Pi extensions

`packages` and `extensions` list the Pi extensions and packages Supernova loads. See [Configuration](configuration.md#pi-extensions-and-packages).
