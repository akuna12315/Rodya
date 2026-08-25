# AI Chat Dialog — Design Spec

**Date:** 2026-01-11  
**Status:** approved

## Overview

A single-page frontend AI chat application mimicking web AI interfaces (ChatGPT/Claude style), with the key differentiator of per-conversation customizable system prompts. Users configure an OpenAI-compatible API endpoint and chat with the AI through a two-panel interface: conversation list on the left, chat area on the right.

## Tech Stack

| Layer | Choice | Rationale |
|---|---|---|
| Framework | Vue 3 (Composition API) + Vite | User preference, lightweight, fast HMR |
| UI Library | Element Plus | Rich components (dialog, form, sidebar, input) |
| Custom CSS | Hand-written | Chat bubbles, streaming cursor, layout tweaks |
| Storage | IndexedDB via Dexie.js | Unlimited capacity, structured queries for conversations & messages |
| API | OpenAI-compatible `/v1/chat/completions` | Industry standard, works with OpenAI, DeepSeek, Groq, Ollama, etc. |
| Streaming | SSE via `fetch` + `ReadableStream` | Standard for streaming chat completions |

## Layout

Two-panel desktop layout (responsive not required in v1):

```
┌───────────────┬──────────────────────────────────────┐
│  📁 对话列表   │  对话标题                  [⚙ 设置] │
│  🔍 搜索      │  ┌──────────────────────────────┐   │
│  [+ 新建]     │  │ 系统提示词（可编辑）          │   │
│ ────────────  │  └──────────────────────────────┘   │
│  翻译助手 (3) │                                      │
│  代码审查 (12)│   👤 用户消息                        │
│  写作润色 (8) │   🤖 AI 回复（流式逐字输出）         │
│               │                                      │
│               │   ┌──────────────────────┐ [发送]    │
│               │   │ 输入消息...           │ [■ 停止] │
│               │   └──────────────────────┘           │
└───────────────┴──────────────────────────────────────┘
```

## Data Model (IndexedDB)

### `conversations` table
| Field | Type | Description |
|---|---|---|
| `id` | auto-increment | Primary key |
| `title` | string | User-given or auto-generated title |
| `systemPrompt` | string | Per-conversation system prompt |
| `createdAt` | Date | Creation timestamp |
| `updatedAt` | Date | Last activity timestamp |

### `messages` table
| Field | Type | Description |
|---|---|---|
| `id` | auto-increment | Primary key |
| `conversationId` | number | FK to conversations.id |
| `role` | 'user' \| 'assistant' \| 'system' | Message role |
| `content` | string | Message body |
| `createdAt` | Date | Message timestamp |

### localStorage (sensitive, not in IndexedDB)
| Key | Type | Description |
|---|---|---|
| `apiKey` | string | OpenAI-compatible API key |
| `baseUrl` | string | Default `https://api.openai.com/v1` |
| `model` | string | Default `gpt-3.5-turbo` |
| `maxTokens` | number | Context token limit, default 4096, 0 = unlimited |

## Component Tree

```
App
├── AppHeader            (app title, settings gear icon)
├── ConversationSidebar  (left panel)
│   ├── NewConversationBtn
│   ├── SearchInput
│   └── ConversationList
│       └── ConversationItem (×N)
├── ChatArea             (right panel, visible when conversation selected)
│   ├── ChatHeader        (title, delete btn)
│   ├── SystemPromptEditor (el-input textarea, auto-save)
│   ├── MessageList
│   │   └── MessageBubble (×N)  (user/assistant variants)
│   ├── StreamingIndicator  (blinking cursor during stream)
│   └── ChatInput          (el-input + send/stop buttons)
└── SettingsDialog       (el-dialog, toggled from AppHeader gear)
    ├── ApiKeyInput       (password type)
    ├── BaseUrlInput
    ├── ModelInput
    └── MaxTokensInput    (number, 0 = unlimited)
```

## Feature Details

### 1. Conversation Management (Left Sidebar)

- **List:** Shows all conversations sorted by `updatedAt` desc. Each item shows title, message count, and relative time.
- **New:** Button at top. Opens a small inline form (or prompt) for title + optional system prompt. Creates conversation in IndexedDB and selects it.
- **Delete:** Hover reveals delete icon. `el-message-box` confirm, then delete conversation + cascade delete all messages.
- **Search:** Filter conversation list by title substring match (client-side).
- **Select:** Click a conversation to load it into the right panel (fetch messages from IndexedDB).

### 2. Settings Dialog

- Gear icon in top-right opens `el-dialog`.
- **API Key:** `el-input` type=password, show/hide toggle.
- **Base URL:** Default placeholder shows `https://api.openai.com/v1`.
- **Model:** Default `gpt-3.5-turbo`, free-text input for custom model names.
- **Max Tokens:** Number input, default 4096. Label explains "0 = no limit".
- All fields auto-save to localStorage on blur/change. No explicit save button needed (or a single save button at bottom).
- Validation: Base URL must be a valid URL, API Key required before sending messages.

### 3. Chat Area (Right Panel)

- **System Prompt Editor:** `el-input` type=textarea at the top, pre-filled with conversation's system prompt. Auto-saves to IndexedDB on blur (debounced 500ms).
- **Message List:** Scrollable area. User messages right-aligned (or distinct style), assistant messages left-aligned. Auto-scroll to bottom on new message or during streaming.
- **Chat Input:** `el-input` type=textarea, 3 rows, resizeable. Enter sends, Shift+Enter newline. Send button on the right. During streaming, send button replaced by "Stop" (red) button.
- **Empty State:** When no conversation is selected, show a centered placeholder ("Select or create a conversation" or similar).

### 4. Message Sending & Streaming

1. User types message, clicks send (or Enter).
2. Message saved to IndexedDB as `role: 'user'`.
3. Assistant placeholder message created with empty content, `role: 'assistant'`.
4. Request sent to `{baseUrl}/chat/completions`:
   ```json
   {
     "model": "<model>",
     "messages": [<system prompt>, ...<context messages>, <user message>],
     "stream": true
   }
   ```
   Headers: `Authorization: Bearer <apiKey>`, `Content-Type: application/json`.
5. SSE stream consumed via `ReadableStream`. Each chunk parsed from `data: {...}\n\n` lines. `[DONE]` signals end.
6. Content delta appended to assistant message in UI and periodically persisted to IndexedDB.
7. On complete: final content saved to IndexedDB. Streaming indicator removed.
8. On error: show `el-message` error toast. Assistant placeholder message updated with error text or removed.

### 5. Context Trimming

- Before sending, estimate tokens: `Math.ceil(totalChars / 2)` (rough estimate, good enough for trimming decisions).
- Messages assembled: `[system prompt] + history messages (oldest first) + current user message`.
- If `maxTokens > 0` and estimated tokens exceed limit, drop oldest history messages (after system prompt) one by one until within limit.
- System prompt is NEVER trimmed.
- Current user message is NEVER trimmed.

### 6. Stop Generation

- During streaming, "Stop" button calls `abortController.abort()` on the fetch request.
- Partial content already received is kept as the assistant's reply.
- Final partial content saved to IndexedDB.

## Error Handling

| Scenario | Handling |
|---|---|
| API key not set | Show warning in chat input area, disable send |
| Network error | `el-message` error toast, keep message in list as "发送失败" |
| 4xx response | Parse error body, show `el-message` with API error message |
| 5xx response | `el-message` error toast "服务器错误，请稍后重试" |
| IndexedDB error | `el-message` warning, app continues (degraded but functional) |
| Empty message | Disable send button |
| Streaming parse error | Log to console, skip malformed chunk, continue |

## Out of Scope (v1)

- Multi-user / authentication
- Message editing / regeneration
- Conversation export (JSON/Markdown)
- Markdown rendering (plain text only)
- Responsive / mobile layout
- Dark mode toggle
- Conversation rename
- Multiple API provider profiles

## File Structure

```
src/
├── main.js
├── App.vue
├── components/
│   ├── AppHeader.vue
│   ├── ConversationSidebar.vue
│   ├── ChatArea.vue
│   ├── ChatInput.vue
│   ├── MessageBubble.vue
│   ├── MessageList.vue
│   ├── SystemPromptEditor.vue
│   └── SettingsDialog.vue
├── composables/
│   ├── useConversations.js    (CRUD + IndexedDB)
│   ├── useMessages.js         (CRUD + IndexedDB)
│   ├── useChat.js             (send, stream, stop, context trimming)
│   └── useSettings.js         (localStorage read/write)
├── db/
│   └── index.js               (Dexie schema + db instance)
└── utils/
    └── tokenEstimator.js      (rough token count)
```
