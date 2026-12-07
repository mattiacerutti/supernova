# Add or change models

Supernova includes the major providers, such as Anthropic, OpenAI, Google, and OpenRouter. To use one, connect it in **Settings → Providers**, then pick a model and thinking level in the composer. Edit `models.json` only when you need something Supernova doesn't include.

## Choose how to connect

| What you have                                                   | What to do                                                        |
| --------------------------------------------------------------- | ----------------------------------------------------------------- |
| A subscription or API key for a built-in provider               | Connect it in **Settings → Providers**                            |
| An API key in an environment variable, such as `OPENAI_API_KEY` | Nothing: Supernova uses it when the provider isn't connected      |
| A local model server, such as Ollama, LM Studio, or llama.cpp   | [Add a provider](#add-a-provider) in `models.json`                |
| A proxy or gateway in front of a built-in provider              | Set the provider's `baseUrl` in `models.json`                     |
| A built-in model with the wrong limits or prices                | [Override the model](#override-a-built-in-model) in `models.json` |

Built-in model lists update from [pi.dev/models](https://pi.dev/models) about every four hours. The last list is kept, so models stay available offline.

## Add a provider

`~/.supernova/models.json` holds one object, `providers`, keyed by provider id. Use a built-in provider's id (`anthropic`, `openai`, …) to change it, or any other id to add a provider. The file can contain `//` comments and trailing commas.

### Example

```json
{
  "providers": {
    "local": {
      "baseUrl": "http://localhost:8080/v1",
      "api": "openai-completions",
      "apiKey": "none",
      "models": [{"id": "llama-3.1-8b", "contextWindow": 32768}]
    },
    "anthropic": {
      "modelOverrides": {"claude-sonnet-4-5": {"contextWindow": 1000000}}
    }
  }
}
```

The file holds one object, `providers`, keyed by provider id. Use a built-in provider's id (`anthropic`, `openai`, …) to change it, and any other id to add a provider. The file may contain `//` comments and trailing commas.

### Provider keys

| Key              | Type       | Meaning                                                                                                                                                                              |
| ---------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`           | string     | The name shown in Supernova.                                                                                                                                                         |
| `baseUrl`        | string     | The endpoint. On a built-in provider, it replaces the endpoint of all its models. Required for a provider of your own.                                                               |
| `api`            | string     | The API its models speak, such as `openai-completions`, `openai-responses`, `anthropic-messages` or `google-generative-ai`. Any API `pi-ai` supports works. A model can set its own. |
| `apiKey`         | string     | The key, as a [value](#values). A stored sign-in for the provider takes precedence.                                                                                                  |
| `headers`        | object     | Headers sent with every request, as [values](#values).                                                                                                                               |
| `authHeader`     | boolean    | Also send the key as `Authorization: Bearer <key>`.                                                                                                                                  |
| `compat`         | object     | Settings for servers that differ from the API they imitate, such as a server that doesn't take a `developer` role. Its keys depend on `api`.                                         |
| `models`         | array      | [Models](#model-keys) to add, or to replace by id.                                                                                                                                   |
| `modelOverrides` | object     | [Changes](#override-a-built-in-model) to the provider's models, keyed by model id.                                                                                                   |
| `oauth`          | `"radius"` | With `baseUrl`, adds a self-hosted Radius gateway, signed in to through its own login.                                                                                               |

An entry that sets only `name` or `api` shows an error: it would change nothing.

### Model keys

Each entry in `models` adds a chat model, or replaces the provider's model of the same id.

| Key                             | Type                         | Default              | Meaning                                                                                                       |
| ------------------------------- | ---------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------- |
| `id`                            | string                       | required             | The id sent to the provider.                                                                                  |
| `name`                          | string                       | `id`                 | The name shown in Supernova.                                                                                  |
| `api`                           | string                       | the provider's       | The API this model speaks.                                                                                    |
| `baseUrl`                       | string                       | the provider's       | This model's endpoint.                                                                                        |
| `reasoning`                     | boolean                      | `false`              | Whether the model can think before answering.                                                                 |
| `thinkingLevelMap`              | object                       | none                 | The provider's value for each thinking level (`off` … `max`); `null` marks a level the model doesn't support. |
| `input`                         | array of `"text"`, `"image"` | `["text"]`           | What the model accepts.                                                                                       |
| `contextWindow`                 | number                       | `128000`             | Its context window, in tokens.                                                                                |
| `maxTokens`                     | number                       | `16384`              | The most tokens it writes in one answer.                                                                      |
| `cost`                          | object                       | all `0`              | Prices per million tokens: `input`, `output`, `cacheRead`, `cacheWrite`.                                      |
| `inputLimits`                   | object                       | none                 | Request and image limits, such as `images.maxPerMessage`.                                                     |
| `promptCache`                   | object                       | none                 | How long the provider keeps a prompt cache, in seconds: `short` and `long`.                                   |
| `samplingParams`                | object                       | none                 | Parameters sent with every request, such as `temperature`.                                                    |
| `samplingParamsByThinkingLevel` | object                       | none                 | Parameters per thinking level, over `samplingParams`.                                                         |
| `headers`                       | object                       | none                 | Headers sent with this model's requests, over the provider's.                                                 |
| `compat`                        | object                       | the entry's `compat` | As the provider's `compat`, for this model, merged over it.                                                   |

A definition doesn't inherit from the model it replaces: keys it leaves out take the defaults above. Only `api` and `baseUrl` come from the provider's models when neither the definition nor the provider sets them. To change a few fields of a built-in model, [override it](#override-a-built-in-model) instead.

### Values

`apiKey` and header values are used as written, except:

| Value                | Result                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| `$NAME` or `${NAME}` | The environment variable, also inside text: `"Bearer $TOKEN"`.                                   |
| `!command`           | The output of a shell command, run on the server at each request, with the server's permissions. |
| `$$`, `$!`           | A literal `$` or `!`.                                                                            |

## Override a built-in model

`modelOverrides` changes fields of a provider's models, by id, and leaves the rest as they are. It takes the same keys as a model, except `id`, `api` and `baseUrl`. Objects merge into the model's own: overriding `cost.input` keeps its other prices.

```json
{"providers": {"openai": {"modelOverrides": {"gpt-5": {"name": "GPT-5 (team)", "maxTokens": 32000}}}}}
```

## Troubleshooting

### A change doesn't show up

Supernova reads `models.json` again each time you open the model list. Only the global file is read; a project's `models.json` is ignored.

### A provider or model is missing

An entry that can't apply shows its error in the model list, and the rest of the file still applies. When an edit breaks the whole file, Supernova keeps the last version that worked. A provider whose `apiKey` or header names an unset environment variable stays unconnected, and its requests fail naming the variable.

### An override has no effect

Definitions and overrides change chat models only. Built-in image and classifier models stay as they ship.
