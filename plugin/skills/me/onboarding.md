# The first questions

One idea: people answer in bulk, and only the private side needs them to name things.

## The rules

- **Nothing is read before this is done.** No answer means not now.
- **One answer can cover a whole group.** "Everyday" opens 14 parts at once.
- **Bulk never opens a private part.** Closing or locking them in bulk is fine. Opening one takes its name, and several names in one reply are fine too.
- **Every question can be skipped.** Skipping leaves those parts closed.
- **Say it back once.** One short receipt, and no "are you sure".
- **Don't ask again.** A part with an answer is settled. If a later version adds a part, ask only about that one.
- **Only the owner answers,** about their own life. If the inbox belongs to someone else, stop there.

## 1. Make the folder

Tell them in a line what's coming, then run `npx claude-mem me start`. It makes the folder, and it turns on password hiding for everything Claude-Mem saves, in all their projects, because old mail is full of lines like `password: ...`. Say so.

It also opens the page, which asks the same four things with big buttons. Here or there, it's the same answers. If they're answering on the page, wait for them to say they're done, then read `choices.md` and go to step 4.

## 2. Show the menu once

```
Nothing has been read yet. You choose what I can look at.

Everyday   food, music and books, how you like things done, style, trips, work,
           friends, family, pets, gifts, jokes, learning, old accounts, photos
Patterns   daily rhythm, who you answer first, who you drifted from, your voice,
           promises, what others say, subscriptions
Private    health, mood, recovery, love, sex, identity, faith, politics, money,
           legal, conflict, loss, children, exact places

Answer in bulk, like: "everyday, no family, never money"
```

This is the short version. The real list, with what each part means, is `../../ui/personal-ai/menu.json`, and it's the one the page and the command read. If they ask what a part covers, look there.

## 3. Ask

If you have the question card (`AskUserQuestion`), ask these four together:

| Header | Question | Choices |
|---|---|---|
| Look at | What can I look at? Type any exceptions. | Everyday stuff · Everyday and patterns · Nothing yet |
| Private | The private side stays closed unless you name a part. Anything to change? Type names to open them. | Keep it closed · Lock all of it |
| Where | Where can I look? (pick any) | Email · Old chats · Old web pages and GitHub · Notes, photos and files |
| Pictures | How should your stories look? Your own photos always come first. | Matching photos · Simple drawings · My ChatGPT · My own image key |

If `npx claude-mem me` said their cmem.ai plan paints story pictures, put **Painted by Claude-Mem** first, in the place of My own image key. Never offer it to anyone else.

Say in the choices what each one sends out:

- **Matching photos:** a plain word like "bowling shoes" goes to Wikimedia Commons, never your story.
- **Painted by Claude-Mem:** it comes with their paid plan. Our image model gets a few plain words and two colors for each scene, never the story, and the words aren't kept.
- **Simple drawings:** nothing leaves this computer.
- **My ChatGPT:** OpenAI gets a short description of each scene, and it uses your plan.
- **My own image key:** the same, on your own account, and you pay for it.

Without a card, ask the first two as text in one message and the other two in the next.

If they open everything, show the private list once and ask if any of those should open. Then leave it.

## 4. Save it

Put the answers together as one reply, in their own words, and hand it over:

```bash
npx claude-mem me answer "everyday, no family, never money. Where: email, old chats. Pictures: matching photos"
```

| They say | It means |
|---|---|
| "everyday" | the 14 everyday parts: yes |
| "all of it", "everything", "sure" | everyday and patterns: yes. Then show the private list once |
| "everyday, no family" | everyday yes, Family not now |
| "never money", "money is off limits" | Money: never |
| "love and loss are fine" | Love and Loss: yes |
| "lock the private side" | every private part without a yes: never |
| "just food and music" | those two yes, everything else not now |
| "skip", "later", no answer | nothing changes, so it all stays closed |

"No" means not now. Only words like never, off limits, don't ask or lock mean never. The last word on a part wins, and naming a part beats naming its group.

- "Nothing yet" on the card is an answer, so save it as `"no everyday, no patterns, no private"`. Then it's settled and nobody asks again.
- Leave quote marks, backticks and dollar signs out of what you pass on.
- If it says it didn't get a word, ask about that word only.
- Nothing picked under where is `Where: none`. "Notes, photos and files" on the card covers the last two places in the list.

Each part of the reply starts a new sentence, and where and pictures start with their own word. Without it, "photos" would be read as a part of their life. Everything you leave out stays as it was.

## 5. The receipt

Show what the command printed, as it is:

```
Got it. I can see 13 of 35.
Closed: family, your patterns and the rest of the private side.
Locked: money. I won't look or bring it up.
Change any of it by saying so, or on the Privacy tab.
```

Then offer one way to begin, from the parts they opened. A first dig needs a session in the personal folder. If this isn't one, give them the line to type, as `SKILL.md` says.

If they turn a part off later, the looking stops. Notes already written stay until they ask for those to go, so offer that.
