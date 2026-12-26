# Kohaku

![The Kohaku title screen, with a small tin of fish food tilting below the name](assets/title-screen.webp)

A little browser game about a koi named Kohaku and some lilies.

When I say little, I mean little. The game itself is 79.4 KB :)

It's night, the pond is foggy, and someone just tipped a tin of fish flakes into the water. Sweep the lily pads aside and lead your koi around the rocks to its dinner. There's no score, no timer and no way to lose.

![An orange koi swimming between lily pads on a foggy night pond, beside a glowing lantern](assets/pond.webp)

## How to play

Download the files in the repo above (no need to download the assets folder) and save them into a folder on your desktop. To start playing, simply double-click `index.html`, or right-click it and open it with your browser of preference.

- **Move your mouse** (or drag your finger) to push the lilies away. The koi follows you.
- **Get to the flakes** and let the koi eat them all. The pond then fades out and a new one appears.
- **Click once** if you don't hear anything. Some browsers keep the sound off until you do.

## Leave it alone for a bit

Stop moving the cursor for 10 seconds and the pond settles down. The flakes fade, the lights dim, a 24-hour clock appears and the koi swims wherever it likes. Move the mouse to pick up where you left off.

![The dimmed pond at rest, with a large clock reading 20:48 and the koi swimming below it](assets/resting-clock.webp)

## What's in the water

- Every pond is different, and so are the markings on every koi.
- The lilies drift on a small real-time water simulation, so they swirl, bump into each other and float back.
- The game uses no image or sound files. The lilies, rocks, lanterns, food tin and water sounds are all made in code when the game loads.

## Files

| File | What it does |
|---|---|
| `index.html` | The page |
| `styles.css` | The title screen and clock |
| `script.js` | Everything else |
| `assets/` | Screenshots for this page. The game doesn't need them |

It's plain HTML, CSS and JavaScript with WebGL 2. There are no libraries and nothing to install or build.

## Good to know

- You need a browser with WebGL 2, which any recent version of Chrome, Edge, Firefox or Safari has.
- It works offline. The fonts come from Google Fonts, so without internet you'll see a fallback font instead.

## Make it yours

A few easy things to change in `script.js`:

| Setting | What it changes |
|---|---|
| `REST_AFTER` | Seconds of stillness before the clock appears |
| `LOADING_TIME` | Seconds the title screen stays up |
| `PATH_WIDTH` | How wide a path you sweep through the lilies |
| `PATH_HOLD` | Seconds the path stays open |
| `POND_AREA` | How much pond fits on the screen |

## The name

Kohaku (紅白) is Japanese for "red and white", and the name of the koi variety with red markings on a white body.
