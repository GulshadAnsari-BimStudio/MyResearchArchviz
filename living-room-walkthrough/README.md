# Living room walkthrough

An interactive 3D living room that runs in any modern browser, on a computer, tablet or phone.
Designed and modelled in Blender by Gulshad Ansari BIM Studio.

- **Walk:** click or tap the floor, or use W A S D / arrow keys. Drag to look, scroll or pinch to zoom.
- **Lights:** ceiling cove, curtain and shelf LED, downlights and floor lamp, each on its own switch. You can also click the lamp.
- **Curtains:** drapes and sheers open and close separately. You can also click them.
- **Sofa:** click it to change the colour.
- **Outside:** day or night.

The lighting was calculated in Blender, one picture per light, and is mixed live on the page.

## Run it on your computer

    python3 -m http.server 8000

Then open http://localhost:8000. Opening `index.html` directly does not work, because browsers block 3D files loaded that way.

Uses [three.js](https://threejs.org) (MIT licence, in `vendor/`). Room design and artwork: all rights reserved.
