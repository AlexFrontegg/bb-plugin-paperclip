# Paperclip for bb

See the Paperclip tasks you started, what agents are waiting on you for, and
which of your tasks are stuck, without leaving bb.

## What you get

- A **Paperclip** page in the sidebar with these views:
  - **Inbox**: one list of questions, reviews and stuck tasks, newest first or by
    request, with the question itself as the title and its details next to it.
    Repeated access requests and questions about the same task share one row.
  - **Board**: one card per request you started, in the column of whoever has to
    move next: Your turn, Stuck, Agents on it, Not started.
  - **Tasks**: every open task, grouped by agent, status or request, with
    filters for one agent and one status.
  - **Routines**: the routines you created or are responsible for, failing ones
    first, each with its agent, triggers, next run and how its last run went, or
    the task it is running now. Archived routines are left out.
  - **Threads**: which bb thread follows which tasks.
- Short request names made from the Slack message. **Rename** changes a name in bb only.
- A badge with the number of questions, reviews and stuck tasks; access requests
  are not counted.
- A desktop or mobile notification when something new needs you, a task
  becomes stuck, or a run of one of your routines fails. The first sync is silent.
- Links to each task in Paperclip and to its Slack thread.
- bb threads to work through your tasks with a local agent. Each task belongs to
  one thread at a time, and a thread can hold any number of tasks. A thread set
  on an epic covers its current and future subtasks unless a subtask gets its
  own thread.
  - **Discuss** on anything in a request opens one thread for the whole request
    and starts with the item you picked. **Separate thread** gives one task its own.
  - A question asked from outside the request, such as by the stuck task watchdog,
    shows in the request of the task it names. It is marked when that task is done.
  - To pick several, point at a row's icon (or tap **Select** on a phone), or drag
    one board card onto another, then **Discuss together**. The search button finds
    any task by Jira key. **Options** adds picks to an existing thread, undoes a
    split with **Follow parent's thread**, or stops updates.
  - The **Threads** view and a row at the top of each thread show what it follows.
  - In a thread, ask the agent to add, split out or drop tasks.
- New questions and stuck tasks are posted to the thread that holds the task.

## How it works

The plugin reads Paperclip with your board API key, using GET requests only: it
never answers, approves, or changes anything. Thread agents are told to show you
exactly what they will change in Paperclip or GitHub and wait for your OK.

- Inbox: every 3 minutes.
- Your task trees: every 15 minutes; new root tasks are discovered hourly.
- Your routines: every 10 minutes.
- When Paperclip is down, the page keeps the last good data and says how old it is.

## Setup

You need bb 0.52 or newer, `git`, and a Paperclip account. The Paperclip address and company are already filled in for our Common
instance; you can change them in the plugin's settings.

1. Install the plugin:

   ```
   bb plugin install git:github.com/AlexFrontegg/bb-plugin-paperclip@^1.0.0
   ```

2. Get your own Paperclip key. This opens a browser page where you approve it:

   ```
   npx paperclipai auth login --api-base https://agent.common.backegg.io
   ```

3. Hand the key to the plugin without printing it (needs `jq`):

   ```
   bb plugin config paperclip set apiKey "$(jq -r '.credentials | to_entries[] | select(.key | contains("agent.common.backegg.io")) | .value.token' ~/.paperclip/auth.json | head -1)"
   ```

   You can also paste a key in Settings → Installed plugins → Paperclip.

4. Open **Paperclip** in bb's sidebar. The first sync takes a few seconds.

Use your own key: the page shows the tasks and questions of the person the key
belongs to. It is stored as a secret setting and only the plugin's server reads it.

Agents in the threads read and change Paperclip through the Paperclip MCP server,
so add that to your agent if you want them to act and not only talk. The plugin's
settings also choose the agent, model and reasoning level for new threads.

### Updates

```
bb plugin outdated
bb plugin update paperclip
```

## Development

```
npm install --include=dev
npm run typecheck
npm test
bb plugin install . --yes
```

To release, raise `version` in package.json, commit, and push a matching tag such
as `v1.0.1`. Never move a tag that was already pushed; bb refuses it.
