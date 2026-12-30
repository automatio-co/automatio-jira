# Automatio for Jira

Give a Jira work item to Automatio. The summary and the description become the task; you can change the words first. The status and the result come back to the work item, and one press adds the result as a comment.

Automatio is one AI agent for automation, coding and research, in one chat. You describe a job in plain words; the agent opens a real browser, does research, writes and runs code, and brings back the finished result.

You need an Automatio account of your own. It is free to start: 1,000 credits, no card. Paid plans start at $18 a month, see https://automatio.ai/pricing.

![The words of the task, taken from the work item](listing/1-new-1840x900.png)

![The result as a comment](listing/3-comment-1840x900.png)

## Use it

1. Open a work item and press **Automatio** under its title.
2. The first time: make an API key at https://automatio.ai/integrations?tab=api-keys with "Agent runs" ticked and a spending limit, and paste it.
3. Change the words of the task if you like and press **Start**.
4. Close the page if you want. When you come back, read the result, add it as a comment, ask for more, or open it in Automatio.

In Rovo, a custom agent can use the tools "Start an Automatio task" and "Read an Automatio task". They run on the key of the person who asks.

## Who sees what

- Each person has a key of their own. It is kept in Forge's encrypted secret storage and is never shown again, not even to its owner.
- Everybody who can open the work item sees that a task runs, how it ended and the first 200 characters of its words.
- The result, the link to it and what it cost are shown only to the person who started the task, until they add the result as a comment.
- To show a colleague the current status, the app asks Automatio with the key of the person who started the task. It takes the status and nothing else.
- Sent to Automatio: the words of a task, when Start is pressed. Attachments and comments of the work item are not sent.

## How it is built

A Forge app: a UI Kit issue panel, one resolver, two actions for Rovo, no server of our own.

A task takes minutes and a Forge call may take 25 seconds, so no call waits for a task: the open panel asks for the status every five seconds. The start is written down before it is sent, with the idempotency key that Automatio knows it by. When no answer comes, "Ask again" sends the same start, and Automatio answers with the task that is already there.

## Test

```
npm install
npm test
npm run lint
```

The tests run against stand-ins for Automatio, Forge storage and Jira, without a network. `forge lint` needs Node 24.22.1 or newer, or 22.23.4 or newer on version 22.

## Help

Docs: https://automatio.ai/api-docs. Support: support@automatio.ai. Privacy: https://automatio.ai/privacy. Terms: https://automatio.ai/terms-of-service.

MIT licence.
