# 小In pixel renderer

`pixel-xiaoin.js` is the character engine supplied by the user in
`小in-前端交付包` (v1.0). Its character matrices, animation frames, palette logic
and scene text are retained. The UMD wrapper is adapted to an ES module so the
app does not install `window.XiaoIn` or load a separate script.

`PetAvatar.tsx` uses only its pure frame, gaze, palette and draw functions. React
owns animation lifetime, visibility, theme changes and reduced-motion handling.
The delivery package's standalone demo pages and Bloub compatibility layer are
not loaded by the app. No external image, font or network request is required.
