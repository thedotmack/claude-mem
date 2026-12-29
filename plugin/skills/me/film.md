# Turn one of their stories into a short film

It's 40 to 60 seconds with the ending, tall like a phone, drawn entirely in code, with words on the screen, music and effects. When it's good they laugh, and then they send it to the person who was there.

You write one file, `film.mjs`. Claude-Mem draws it, makes the sound and saves the video. It takes you a while, so do it in the background if you can, and say when it's ready.

## The steps

1. `npx claude-mem me film start <story id>` says where the story is and where to write. The first time ever, it also fetches the drawing package.
2. Read the story. Write the lines first, then the shots.
3. Read the list at the top of `film/parts.mjs`, `draw.mjs`, `words.mjs` and `sound.mjs`, beside this file. That's everything you can use. Look further down only when you need to see how something is drawn.
4. Write `film.mjs`. After each scene or two: `npx claude-mem me film look <story id> <scene name>`, then open the picture it names and look at it. With no scene name you get the start, middle and end of every scene.
5. Fix, look again, and only then `npx claude-mem me film make <story id>`. It puts the video on their page.

Tell them it's on their page, on the first and last card of the story. Send no link and no path.

## Start with what's true

Everything comes from the story in `stories.json`. Dates, numbers and quotes stay exactly as they are, typos included, because the typo is often the best part. If the story has a real photo, save it for the end.

Don't add events. A cookie can look worried and a clock can tick, but nothing happens that didn't happen. If a joke needs a new fact, look for the joke that's already in there.

There are no people in these films. Things and animals do the acting: two friends up all night become two old computers. Use no name the story doesn't use, and no company's logo.

## Find the shape of it

The lines are short and said straight, as if none of this were strange. Most films go like this:

1. **The hook.** The oddest true thing, in about ten words, over a face that's already big on the first frame. No "once", no setting up.
2. **Where and when.** Two or three words.
3. **The trouble, again and again.** Three or four times, each one shorter, closer or bigger.
4. **The turn.** Someone does something about it, and the light changes.
5. **The one idea underneath, shown twice.** The way that fails and the way that works, in the same spot at the same size: a heavy bottom keeps a can standing, warm chocolate bends. This is the picture people remember.
6. **The straight face.** Two flat lines that match, the second one sillier. "Can: still standing. Cat: also still standing." Leave a quiet second between them.
7. **Back to the start**, with something changed, or on the photo.

A tender story takes the same path with less noise. The trouble comes nearer instead of getting louder, and the last two lines are simply true. Never joke about a loss.

The words never describe the picture. If we can see the cat pushing, say when, or how often, or why.

## The file

```js
// No imports. k is the whole kit. Everything depends on t alone, because the film is drawn in pieces, out of order.
export default async k => {
  const { W, PAL } = k; // const photo = await k.photo('pictures/show.jpg');
  return {
    title: 'The missing sock',
    scenes: [
      { id: 'hook', d: 3.4, say: [['This dog steals|*one* sock a week.', .15, 3.3]],
        draw(c, t) {
          k.den(c, t, { pal: 'plum', y: 1580, zoom: 1 + .02 * t, blur: 6 });
          k.at(c, 540, 1580, 12.5, k.dog, t, { mood: 'smug', look: [t < 1.6 ? -.8 : 0, 0], lid: .35, pup: .6 });
          k.grade(c, PAL.plum.grade);
        } },
      { id: 'sundays', d: 2.6, say: [['Every. *Single.* Sunday.', .1, 2.5]],
        draw(c, t) {
          const cam = k.Cam({ x: .1 * t, y: .62, z: -1.1 });
          k.kitchen(c, t, { cam, pal: 'night', clock: false, window: false }); // room for the words
          k.put(c, cam, k.lerp(-1.1, .9, k.lin(t, 0, 2.4)), 0, 1.1, 1, k.dog, t, { pose: 'walk', bite: b => k.at(b, 0, 0, 1, k.towels, t, { w: 14 }) });
          k.grade(c, PAL.night.grade);
        } },
      // …
    ],
    // at.hook, at.sundays and so on are when each scene starts. at.end is when the ending does.
    music(a, at) {
      a.mood('sneaky', 0, at.sundays, { key: 'D' }); a.mood('funny', at.sundays, at.end, { key: 'D' });
      a.boing(at.hook + 1.6); a.steps(at.sundays + .2, 8, .28);
    },
    closing: { accent: '#ffd75e' }, // the ending comes by itself: the logo, then their page
  };
};
```

- `c` is a plain canvas, 1080 by 1920. Anything the kit lacks, draw with `k.shape`, `k.smooth` and `k.eyes`, in the same way: a clean silhouette, one shadow tone, one dark line around it. Put it in a function at the top of the file.
- `say` is `[words, from, to, options]`, in seconds of that scene. Use `k.paper` for what somebody really wrote. It has to be in the story word for word, or `make` stops.
- `k.label` and `k.paper` go after `k.grade`, or they come out dim. The words in `say` go on top by themselves.
- 12 to 18 scenes, most of them 1.5 to 4 seconds. Cuts are hard. Dissolve only when time passes.

## Drawing it

- **Color:** the story's own `deep` and `pop` for the world, one cool scene set against one warm one, and a single bright accent.
- **The main character:** if the kit doesn't have it, draw your own in one function and use that in every scene.
- **Faces:** give the main character a real one and let it do the work. Half shut eyes are funnier than wide ones.
- **Weight:** something about to fall creeps, hangs there a moment, and goes. Then `k.shake`, `k.flash`, a thud.
- **Moving:** the picture arrives just before its word. Every shot keeps moving a little, even the still ones, with a slow push in or a blink.
- **Close:** come close more often than feels natural.
- **Room for words:** they sit in the top third, down to about y 620. Keep windows, clocks and faces out of there, or move the words down to the bare wall.

## The sound

Sneaking wants a walking bass in a minor key. The moment things get fixed wants a little march in the major. Put every thump and creak on the exact moment it happens, and stop the music completely for the straight face with `a.hush(from, to)`. A mood fills a stretch. For the key beats, write a few notes yourself with `a.tune` and `a.bass`.

## Look at it like a viewer

Look at the start, middle and end of every scene, about as big as on a phone. You're looking for words that touch something or go by too fast, a face that's gone strange, a thing floating above its shadow, two scenes in a row that look the same, and a moment where nothing moves. Fix what you find and look again. The first version is never the good one.

## It's theirs

The film stays on their computer until they share it. When they share the story on my-space.ai, a switch sends the film along. It ends with the Claude-Mem logo and their own my-space.ai page, once they have something up there.

The way of telling comes from [Claude Animated Shorts](https://github.com/mromidev/claude-animated-shorts) by Mr omi, a free skill with an MIT license. If they ask how these films came about, say so.
