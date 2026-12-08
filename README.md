# Orchard Blade

A fruit-slicing browser game in a single `index.html`: no build step, no external assets. Everything is drawn on a canvas and every sound is synthesized with the Web Audio API.

## Play

Open `index.html` in a browser (Chrome recommended), or visit the deployed site.

- **Hold the left mouse button and swing** to slice. Slice 3 or more fruit in one swing for a combo bonus.
- **Bombs** cost one of your 3 lives. Missed fruit cost nothing.
- **First click** locks the cursor to the game. **Esc** releases it and pauses.
- **F** or the bottom-right button toggles fullscreen. **P** pauses.
- **Settings** has a mouse-sensitivity slider (active while the cursor is locked) and a sound toggle.

The game was built for a DIY air mouse (ESP32 + MPU6050) that acts as a Bluetooth mouse and holds the left button while you swing, but any mouse or trackpad works.

## Deploy

It's a static site: serve the folder as-is. On Vercel, no framework preset or build command is needed.
