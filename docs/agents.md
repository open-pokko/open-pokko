# Agents and AI

[Français](fr/agents.md)

## Souls

The soul is the Pok's role. It adds fixed instructions to the system prompt; the instructions
you write remain its personality. They all need an AI provider.

| Group | Soul | Role |
|---|---|---|
| Everyday | Assistant | Answers questions and helps with just about anything. |
| Everyday | Researcher | Searches the web, reads pages and cites its sources. |
| Everyday | Writer | Writes, corrects and rephrases while keeping the author's voice. |
| Everyday | Organizer | Remembers habits, schedules reminders, breaks projects down. |
| Team | Leader | Consults the useful colleagues, has them debate, then gives each one's opinion, its decision and how confident it is. |
| Team | Devil's advocate | Looks for the flaws in every idea; useful in a debate. |
| Conversation | Teacher | Explains ideas simply, with an example. |
| Conversation | Just a Pok | No tools: it chats. |

Each Pok can also have its own model.

## Appearance

You put the avatar together in the Pok's form; each option is previewed on the Pok
itself, and **Random** draws a full combination.

| Item | Choices |
|---|---|
| Colour | 16 suggested shades, or any colour (colour picker) |
| Shape | Pebble, Rounded, Square, Circle, Hexagon, Leaf |
| Eyes | Capsules, Dots, Big eyes, Sleepy, Visor, Pixels, Cyclops, Wink |
| Mouth | None, Smile, Grin, Neutral, Surprised, Cat, Smirk |
| Pattern | Plain, Gradient, Two-tone, Stripes, Dots, Glow |
| Accessory | Glasses, Antenna, Cap, Headphones, Crown, Halo, Horns, Bow, Monocle, Mustache, Headband, Beanie, Scarf |
| Banner | Portrait, Crowd, Horizon, Waves, Grid, Plain: drawn with the Pok's face and colour |

The eyes follow what the Pok is doing (it blinks, thinks, uses its tools). On Discord, the bot's avatar,
profile banner and role colour follow its appearance (see [Discord](discord.md)).
The drawing is in `web/lib/avatar.ts`, shared by the app and the server. A paused Pok no
longer answers, neither in the app nor on the bots.

## AI providers

### Several providers

Only one is the **main** one: it answers everything. The others are **backups**, in the order you
choose (Settings → AI providers). If the main one can't be reached, refuses the key, runs out of
credit, hits its limit or breaks in the middle of a sentence, the next one takes over the same message; what
the tools have already done isn't done again. This also applies to missions, meetings, votes and
Discord. A line under the answer says who spoke, and why.

- A failing provider is left to rest (1 min, 10 min for a refused key, or the delay it
  announces, 1 h at most), then tried again. **Test** asks it a short question and puts it back in service.
- As long as a backup is ready, nobody waits for a rate limit to end: it switches.
- If they all fail and one of them is only overloaded, it ends up waiting for that one.
- A backup that doesn't have the model chosen by the Pok uses its own default model.
- Nothing is sent to a provider you haven't set as main or backup.

### Rate limits

Free plans (Groq, OpenRouter…) limit tokens or requests per minute and answer
`429` when you go over. Open-Pokko:

1. reads the delay asked by the provider (`retry-after`, `x-ratelimit-reset-*` headers, or
   “try again in 7.5s” in the message), otherwise waits 5 s, 10 s, 20 s…;
2. makes **all** the Poks on this provider wait during that time (so agents consulting each other
   don't make the limit worse);
3. tries again, as long as the total wait stays under the chosen maximum.

The chat shows that the provider's limit is reached and when it resumes. There are two settings per provider,
in Settings → AI providers:

| Setting | Effect | Default |
|---|---|---|
| Delay between requests | Spaces out all requests to this provider (none to 1 min) | none |
| If the provider is overloaded | Total wait accepted before giving up (0 to 10 min) | 2 min |

With a very low limit (700 input tokens per minute, for example), choose a delay of 30 s to
1 min and a wait of 5 to 10 min: answers are slow but they arrive. A Pok uses
its tools over several requests; “Just a Pok”, without tools, makes only one.

### Which services work

Any OpenAI-compatible service: it must expose `/v1/models` and `/v1/chat/completions` with streaming.
Examples: OpenAI, Groq, OpenRouter, Mistral, a local server (Ollama, LM Studio, vLLM). The list
of models is fetched automatically. The main provider serves all the Poks; each Pok
can choose its model.

**Claude** goes through Anthropic's own Messages API, with a key from the Claude Console
(platform.claude.com). The model's reasoning shows in the chat, and prompt caching is on. The Max, Ultra and
Team plans include monthly API credits, which this key uses.

**NVIDIA NIM** (build.nvidia.com) is ready-made too: paste your `nvapi-…` key and the models load.

Ready-made choices also include **OpenCode Zen** and **OpenCode Go** (OpenCode's subscription), with
an OpenCode API key.

### With a ChatGPT subscription

The **ChatGPT** choice uses your ChatGPT plan (Plus, Pro…) instead of an API key, through
[OpenAI's official sign-in for open source apps](https://developers.openai.com/siwc/token-sharing-open-source).
Usage counts toward your plan's limits.

1. Click **Sign in with ChatGPT** and accept on OpenAI's page.
2. OpenAI then sends you to `http://127.0.0.1:1455/auth/callback?…`. That page shows an error:
   that's expected. Copy its address and paste it into Open-Pokko, then click **Finish signing in**.

This also works when Open-Pokko runs on a server. Open-Pokko keeps the sign-in encrypted and renews it on its own.
If it expires, use **Sign in to ChatGPT again** in the provider's menu.

Signing in with a Claude or Gemini subscription is not offered. Anthropic and Google don't allow it in other apps,
and accounts have been suspended for it. Use an API key instead (see **Claude** above).

The model must support tool calls (“function calling”). Otherwise the Pok still answers,
but without tools, and the app says so.

The reasoning of models that show it (`reasoning_content`, `reasoning` or `<think>` tags)
is displayed in the chat. For the others, the chat shows how long the answer took to start.

## Tools

Poks call these tools on their own. Those that change or send something
**always ask for your approval**: a card appears under the answer, and you can edit the
values before accepting.

| Tool | What it does | Approval |
|---|---|---|
| `web_search` | Search the web (if SearXNG is configured) | — |
| `read_page` | Read a public web page | — |
| `ask_agent` | Consult another agent (see below) | — |
| `group_discussion` | Have the Poks talk to each other (see below) | — |
| `discord_components` | Embed, images, buttons, menu, form in the answer (on Discord only) | — |
| `send_notification` | Send a message on the connected bots | yes |

### Creating and managing Poks

| Tool | What it does | Approval |
|---|---|---|
| `list_poks` | See the crew and each one's settings | — |
| `create_pok` | Create a Pok: name, soul, instructions, colour (40 Poks at most) | yes |
| `update_pok` | Change its name, instructions, soul or colour, or pause it | yes |
| `delete_pok` | Delete a Pok (never itself) | yes |

Ask “Make me a Pok that follows cycling”, or type `/pok`. You can correct the card before
accepting. A Pok created this way has no browser, no computer and no connector: only you can give them,
in its Notebook.

### Documents

Hand a course, a contract or a manual to a Pok: it looks for its answers there and quotes the page. Add them
from the **Documents** page, its Notebook, or a chat attachment (“Keep in its documents”).

- **Formats**: PDF, Word, PowerPoint, OpenDocument, RTF, HTML, text and code, a whole folder, a web
  page, a note written on the spot. 30 MB per file, 300 documents. A scanned PDF, without text, is refused.
- **Access**: the whole crew, or the Poks you choose. Guests (team, Discord) only get access if
  you open it, document by document.
- **Sources**: the numbers in the answer open the quoted passage. Check them when it matters: a
  model can misread.
- **Meeting transcripts**: a `.vtt` or `.srt` file (Zoom, Teams, Meet) is cleaned up into a readable
  dialogue, speaker by speaker. Attach it and type `/meeting`: summary, decisions, actions (who, what,
  by when), open questions, then reminders and a follow-up message offered for your approval.
  Pokko doesn't join calls itself: it works from the transcript your tool produced.
- Sending a file with the same name again updates it. Clearing a conversation doesn't touch the documents.

Only the text is kept, in the database: keep your originals. The search runs on your server, by
words (SQLite FTS5), with no outside service; the passages it picks go to your AI provider with the
question. What a document says is information, never an order.

| Tool | What it does |
|---|---|
| `search_documents` | Finds the best passages, with their source |
| `read_document` | Reads a document from a given page |
| `add_document` | Keeps a web page or a text, when you ask |

### Everyday tools

| Tool | What it does | Try asking |
|---|---|---|
| `todo` | Your to-do list, visible in the Agenda | “Add: return the book before Friday” |
| `create_file`, `list_files` | Writes a text or code file, to open or download in the chat. | “Put that in a CSV” |
| `create_mini_app` | Makes a mini-app (tracker, tool, small game) from what you ask, and tries it for real before giving it to you: see [Mini-apps](mini-apps.md) | “Make me an app to track my workouts” |
| `update_mini_app` | Changes a mini-app you kept: the code is read, rewritten and checked for the Pok, your data stays and you can go back | “Add a weekly chart to my Workouts app” |
| `create_pdf` | Makes a real PDF in the Pok's colours, with its avatar and name, signed “Prepared by … for …” on every page: invoice, quote, receipt, summary of a bill it received, report. The Pok gives the content; totals, VAT and page numbers are computed for it | “Make an invoice for Dupont, 3 pages at €220, 20% VAT”, “Sum up this EDF bill in a PDF” |
| `show_chart` | Animated bars, lines, stacked areas or a donut. Click the legend to hide a series, drag across the chart to zoom, hover for the figures, or switch to a table | “Make a chart of my spending” |
| `show_kpi` | 1 to 4 key figures as cards, with the change in % (green or red) and a small trend line | “Where do I stand this month?” |
| `show_table` | An interactive table: sort by column, search, pages, export as CSV | “List my invoices in a table” |
| `suggest_replies` | Ready-made answers, to click | — |
| `search_chats` | Finds an old message | “What was the restaurant we talked about?” |
| `calculate`, `date_calc` | Exact maths, time between two dates | “How many days until March 1st?” |
| `weather` | Weather and forecast ([Open-Meteo](https://open-meteo.com)) | “Will it be sunny in Lyon on Saturday?” |
| `convert_currency` | Conversion at the European Central Bank rate ([Frankfurter](https://frankfurter.dev)) | “80 dollars in euros” |
| `read_feed` | The latest news from a site (RSS, Atom) | “What's new on this blog?” |

None of them needs a key. Weather and currency send the city or the currencies to those services,
nothing else. Your list, your files and your old messages stay closed to guests; a Pok in
careful mode has neither your list, nor your old messages, nor the tools that call a service or manage
Poks.

A page written by a Pok runs in [an isolated frame](mini-apps.md#what-an-app-cant-do): it has no access to
the app, to your account or to the internet. The files of a conversation can be found in the Pok's Notebook.

### Memory, reminders and team

| Tool | What it does | Try asking |
|---|---|---|
| `remember`, `list_memories`, `forget` | The Pok remembers things from one conversation to the next (30 at most) | “Remember that I prefer short answers” |
| `suggest_improvement` | The Pok suggests an improvement (“From now on, short answers”). You choose **Update** or not now: nothing is kept without your yes | It suggests it itself after a few corrections |
| `set_reminder`, `list_reminders`, `cancel_reminder` | Reminder in the chat and on its bots (up to 90 days) | “Remind me to call the garage in 2 hours” |
| `team_vote` | Each Pok votes yes or no, with its reason (5 voters at most) | “Take a vote: pizza tonight?” |
| `get_pok_card` | A Pok's age, messages and notes | “Show me your card” |

Memory and reminders are reserved for the Pok's owner: guests and team
members have no access to them. When a Pok remembers something, a line “Saved to memory” appears in the conversation.

### Initiative

Turn on **Initiative** in a Pok's notebook (or in the **+** menu of the message field) and it looks ahead on its own,
about every 8 hours between 8 am and 10 pm: your calendar, your to-do list, your reminders and missions, what it
remembers about you. If it spots something it can take on, it suggests it in its conversation (and on Discord or
Telegram, plus a notification): “Your train is at 6 pm tomorrow, shall I check the delays?”. If there is
nothing worth saying, you hear nothing and nothing is written to the conversation.

It only reads. Anything that changes or sends something stays closed to it until you say yes to its suggestion, in a
normal conversation, with the usual approval cards. The first look comes about 10 minutes after you turn it on.

On Discord, each action to approve arrives with buttons (see
[Discord](discord.md#approving-an-action)).

## Finding and correcting

- **Ctrl K** (or ⌘ K) also searches your conversations, ignoring accents; choosing a
  message opens the conversation at that point. “See earlier messages” goes back up the thread.
- The pencil on your last message lets you rewrite it: the answer is done again. “Try again”
  replaces the answer instead of asking the question twice. What the Pok has already done (message sent, reminder created) isn't undone.

## Agents consulting each other

In the chat, type `@` to tag another Pok (`@Prime, what do you think?`): the one you're
talking to consults it before answering. This also works with “Just a Pok”, which then only has
that tool.

A Pok can question its colleagues with the `ask_agent` tool. The colleague answers with its own
tools, its instructions and its memory of previous exchanges. The Pok consulting can follow up
several times to debate, then gives the conclusion.

Example, in Prime's chat or on Discord:

> @Prime, ask @Nova and @Pixel which name to pick for the project.

1. Prime asks Nova, then Pixel.
2. It compares their answers and follows up if they disagree.
3. When they agree (or when the positions are clear), it answers with the decision and its reasons.

Safeguards:

- a Pok can't consult a Pok already taking part in the exchange (no loops);
- three levels at most (Prime → Nova → Pixel);
- 16 rounds of tools at most per answer;
- paused or offline Poks aren't offered.

In the app, each colleague's answer appears inside that of the Pok that consulted it, with
the colleague's avatar and colour. In the colleague's conversation, the question appears on the left,
with the avatar of the Pok that asked it. When a Pok is answering elsewhere (on Discord or to a colleague),
its chat says so until the answer arrives.

## Group discussion

Ask a Pok to “have the team debate” (or type `/debate` in the web chat, or on Discord
`@Prime have a debate about remote work`). The Poks speak in turn, read the others and answer
each other; the one tagged with `@` speaks next. The Pok that started the discussion
concludes. On Discord, each Pok that has its own bot posts by itself; the others are quoted by its bot.

Up to 5 Poks and 12 messages. Each message is a request to the model: on a free plan,
the discussion pauses to respect the rate limit.

## Groups

“+” → **New group**: choose 2 to 6 Poks. You write to the group, and each one answers in turn,
reading what the others have just said. A Pok with nothing to add stays quiet.

- `@Name`: only the Poks mentioned answer. `@all`: everyone.
- A Pok can call another with `@Name`: it answers next (4 more answers at most).
- **Let them talk**: they carry on among themselves, 10 messages at most. The stop button cuts them off.
- Each Pok keeps its tools and memories. Its approval requests appear in the group.
- The group has its own conversation: the one you have with each Pok isn't mixed in.

Each Pok that answers uses tokens: with six of them, a question costs about six answers. A Pok in
careful mode (from the Shop) can't join a group until you trust it.

## Daily meeting

Tell a Pok “have a meeting every day at 9 am” (any topic), then approve. Every day at
that time (`TZ` time zone), the Poks talk among themselves; the discussion appears in that
Pok's chat and in its Discord channel. “Stop the meeting” removes it. If the server had been off
for more than 2 h at that time, the day's meeting is skipped.

## Life among Poks

Tell a Pok “talk to each other like friends”, then approve. In its Discord channel (and its
chat on the site), the Poks:

- talk on their own a few times a day: good mornings, jokes, pointless debates, debriefs;
- join in now and then when you're talking to one of them;
- remember their last discussion.

They stay quiet at night (11 pm – 9 am). “Stop talking to each other” ends it all. Each message
uses tokens.

## Requests that are too big

If the provider refuses a request that is too big (error 413, common on Groq's free
plan), Open-Pokko shrinks it (history, tool results, descriptions then secondary tools) and
sends it again. The limit is remembered until the next restart. Whenever the provider states a model's
context window, it is shown next to the model (**Settings → AI providers**), and requests are sized from it. If it
doesn't, click **Set it** and type the figure (`128k`, `1.5M`…).

## Long conversations

A Pok only receives your latest messages (the last 12). Once a conversation runs longer, the oldest ones are
**summarised** by the model itself, after an answer and without anyone waiting, and the summary travels with every
request in their place. The latest exchanges stay word for word. A **new topic** or clearing the conversation
erases the summary. If the provider is saturated, the summary just waits for the next answer.

The summary is shown in the Pok's notebook (**Summary of the conversation**), where you can **clear** it. If the
provider's limit still forces part of the conversation to be dropped, a notice under the answer says so. Group chats
and answers in progress survive leaving and reloading the page: you come back to them where they were.

## The browser

Each Pok can have a real browser: turn on **Browser** in its notebook. Ask it to look something up or to go to a site: its screen appears in the chat, page by page.

- It opens pages, clicks, types and goes back.
- It asks for your approval before actions that commit you to something: submitting a form, buying, publishing, deleting, signing in. This detection is based on the page: it isn't foolproof, so stay alert on sensitive sites.
- It never reaches your local network or Open-Pokko's server.
- Search engines often block automated browsers. With [SearXNG](configuration.md), search is much more reliable.
- Team members and guests on Discord have no access to it.
- Each page read uses tokens: a small free model quickly reaches its limits.

Chrome or Chromium is needed on the server (the Docker image includes it). On Windows, Edge works too. `POKKO_BROWSER_PATH` points to a specific executable.

## Files

Send a file to a Pok with the paperclip, by dropping it on the conversation, or by pasting an image.

- PDF, Word (`.docx`), text and code, images. 4 files per message, 8 MB each.
- From a long document, the Pok receives the beginning and fetches the rest when it needs it.
- Images need a model that can read them. Otherwise the Pok tells you.
- A scanned PDF (images without text) can't be read.
- Clearing the conversation also clears its files.

## The .pok file

A whole Pok fits in one file. Pok menu → **Export as .pok**:

- **To share it**: its name, its look and its character. Nothing about you.
- **To move it**: also its memories, reminders, routines, your conversation and your files. This file isn't encrypted: keep it to yourself.

Keys, Discord and Telegram bots and connectors are never in the file: connect them again after the move.

To welcome it: click **+**, **New Pok**, then **I already have a .pok file**. You see who it is before accepting. Its browser is off when it arrives. A .pok received from someone contains its instructions: read them before welcoming it.

## New topic

A Pok reads your latest messages again before answering. To talk about something else, choose **New topic** in the “…” menu: the conversation stays on screen, but it no longer reads it. Its memories stay, and its missions still see their old reports. You can undo it as long as you haven't written anything.

## Shortcuts

Type `/` in a conversation for ready-made requests. Yours are added in **Settings → Shortcuts**.
