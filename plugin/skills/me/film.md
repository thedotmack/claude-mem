# Write a painted story film

A film is one short text file, `<story id>.film`, beside `stories.json` in their folder. Their page paints it, moves it and plays its music. You never draw anything and never write code. Everything you need is on this page.

## How to do it

1. Find the oddest true thing in the story. That's your first line. Find the turn. That's your ending.
2. Write it in the beats below, 12 to 18 scenes, most of them 1 to 3 seconds. 35 to 55 seconds in all.
3. Use the story's own `deep` and `pop` as `colors`, and quotes word for word from `stories.json`.
4. Run `npx claude-mem me film <story id>`. It checks the script and the telling. Fix what it says, then tell them it's on their page, at the end of the story.

## Tell it in these beats

1. **Hook.** The odd fact in ten words, said straight, over a face so big it fills the picture. No “once”, no setting up.
2. **Where and when.** Two or three words, over the first time it happens.
3. **It grows.** The same trouble three or four times, each one closer, shorter or bigger. `again` does this for you.
4. **The turn.** Someone has had enough. Change the light or the colors here.
5. **One idea, shown twice.** Why it works, in two matching pictures: this one falls, that one stands. Any story has one: before and after, full and empty, one person's way and another's. This is the picture people remember, so give each half the whole frame, one after the other, in the same place and the same size.
6. **The straight face.** Two short lines built the same way, the second one sillier. Leave a look of a second or two between them, with no words.
7. **Back to the start.** End on the first picture with something changed, or on the real photo. The title comes up over it by itself.

**Never say what the picture shows.** If the cat is pushing the can, the words say when, how often or why.
**Gentle stories** use the same beats with `pace: gentle`: the hook is a small strange truth, it grows by coming nearer and not by getting louder, and the pair is two quiet lines. No jokes about loss, and no crashes.

## A whole script

```
title: The missing sock
when: Winter 2011
colors: plum
music: sneaky

bedroom, night
  brown dog at 50 > look left > look me > feel sneaky
  camera: face on dog
  say: This dog steals *one* sock a week.

bedroom, night
  box at 66
  brown dog from left > push box over
  say: Never *two.*

again
  say: Every Sunday.

again
  say: Every. *Single.* Sunday.

desk, night, brush
  calendar at 50 "Mar|4" > shake
  colors: ember
  say: Forty weeks later, you *move the couch.*

den, day
  star at 50 hidden > wait for forty > pop > glow
  brown dog at 22 > feel surprised
  cut: face on dog at found
  say: You found *forty* socks.

den, night
  brown dog at 50 > sleep
  camera: close on dog
  say: All lefts.
```

## Lines

- **Top:** `title`, `when`, `colors`, `music`, `pace` (lively, or gentle). Colors: midnight (blue, yellow), plum (wine, orange), reef (teal, coral), forest (green, gold), disco (purple, gold), ember (red, teal), meadow (daylight green), cocoa (brown, mint). Or the story's own two: `colors: #3a0d1c #ffb03a`, dark then bright.
- **Music:** sneaky, warm, funny, wonder, night, drive, none.
- **A scene** starts with a place, then any of: `night` `day` `dusk`, `light left`, a length like `4s`, `brush` (a paint stroke wipes to it) or `fade`. Leave the length out and it fits the words and moves. A `colors:` line inside a scene changes only that scene.
- **Rooms:** kitchen, bedroom, den. **On a tabletop, small things fill the picture:** desk (with a window), table (bare), spot (one light from above, for the thing that matters most). **Outside:** hills, park, street (it has its own row of houses), sea. **Show:** stage, with a crowd. **split:** two shelves, to set one thing against another: `at 25` is the top shelf, `at 75` the bottom one.
- **`again`** on its own line plays the last big action again, from just before it lands, closer each time and the other way round. Give it its own `say:`.
- **`camera:`** how the scene opens: `wide`, `full` (everyone, the usual), `close on can`, `face on cat`. Add `out`, `left`, `right`, `up`, `down`, `still` or `leaning`; it creeps in by itself.
- **`cut:`** another look inside the same scene: `cut: face on cat at towels` cuts on that word, `at 2` after two seconds, and with neither, on the next `say:`.
- **`say:`** the narrator, up to 14 words, best under 8. Short lines are painted bigger. **`quote:`** real words from the person's own mail, in handwriting. Never make one up. **`when:`** a small date. Put `*stars*` around the one word that matters. Two `say:` lines play one after the other; `say: Hello. at 2` waits.
- **`words: low`** puts the words under the picture. They sit on top by default.
- **`sound:`** only for something no move makes: `sound: cheer at 1.5`. Moves bring their own.

## Parts: `name`, where it is, `> move > move`

- **Animals:** cat, dog, squirrel. Coats: orange, cream, gray, black, white, brown, red. A cat can be `lion` (lion cut).
- **Kitchen and food:** can (`old` `new` `clear` to see inside, `paper` for what fills it, `balance` to mark where its weight is), towels, paper, mug, cookie (`half` `folded`), dish, milk (`sour`), basket, pudding, spoon, cake, pizza, dumbbell, weight
- **Work and mail:** envelope, letter, computer (`busy`), laptop, phone (`cell`), browser, box, bag, book, key, coins, clock, calendar, sign, suitcase, gift
- **Sound and pictures:** mic, headphones, speaker, guitar, tower (radio), cassette, camera, tv, lamp, photo
- **Around:** paw (an arm from the left, `cream` `orange`...), chair, door, plant, tree, house, car, plane, boat, rocket, ball, star, heart
- **Words on a thing** go in quotes: `computer "hello"`, `sign "OPEN"`, `calendar "Jul|14"`, `clock "10:00"`, `browser "hi"`. A real photo: `photo "pictures/cat.jpg" "May 2007"`.
- **Where:** `at 30` across, 0 left to 100 right. `up 40` in the air. `size 1.3`. `near` or `far`. `from left`, `from right` starts out of sight. `behind can`, `on box`, `in can` uses another part's place. `facing left`. `hidden` waits for pop, drop, rise or fade in. `fallen` is already on its side.
- **How it starts:** `on` `off` `open` `closed` `full` `fill 3`, or a color such as `red` `mint` `blue`.
- **Light:** `big shadow` throws a huge shadow on the wall; `only shadow` shows just that.
- Two of the same get a number: `computer`, `computer2`. Or name one: `box as mine`.
- Something that isn't here: use the nearest thing that is. Last choice, `shape "M10 190 L100 10 L190 190 Z" red`, one simple outline in a box 200 by 200.

## Moves

They run one after another. Add a length if you want one: `walk to 60 2s`. `wait 1` waits. **`wait for towels`** waits until that word is said, so the picture lands with it.

- **Anything:** move to 60, hop, jump to 60, fly to 80 40 (across, up), fly to box, drop (falls in), rise, pop, fade in, fade out, leave right, shake, wobble, spin, grow 1.4, shrink .6, tip right, fall right, topple right (leans, hangs, goes), rock right, sway right (heavy: leans, then swings back), stand, turn, glow, nod
- **Things that work:** open, close, on, off, ring, fill 3, empty, wind 3 (clock hands, by hours), flash (camera), gap 1 (browser: a gap nobody can explain), roll to 80
- **Animals:** walk to 60, run to 60, creep to 60 (low), crouch (about to spring), duck (while peeking), sit, stand, loaf, sleep, wake, peek (from `behind`), hide, look left / right / up / down / around / me / at a part, blink, push can (it swings back), push can over (it goes; both put the whole body into it), dive into can, jump to box, eat cookie, eat towels (hangs from the mouth), talk 2s, stretch
- **Feelings:** feel calm, smug, happy, surprised, annoyed, curious, sleepy, sad, sneaky

## Rules

- **People are never drawn.** Someone is their mug, their lit window, their side of two computers. Real faces only come from a real `photo`.
- **No names, addresses or private details** unless the person asked for them in the film.
- **One thing moves at a time,** and the camera is on it.
- Talk to the person as “you”. Plain words, no dashes.
