# minecraft-mod-advisor

Plan mods to maximize compatibility.

Pick the mods you want and the advisor shows which Minecraft version and loader
(Fabric, NeoForge, Forge, Quilt) runs the most of them, what conflicts, and the
exact file to install for each mod and its required libraries.

## Use it

Open `index.html` in a browser. There is nothing to install or build; it needs
internet access to read mod data from [Modrinth](https://modrinth.com).

1. Search and add mods. Mark each **Must have** or **Nice to have**.
2. Compare the columns under **What works together**, or fix the Minecraft version or loader.
3. Pick a column for its install list, with download links and anything left out and why.

4. **Download modpack** saves the set as a `.mrpack` file. Import it in Prism Launcher
   or the Modrinth App to install the loader and every mod at once.

Your plan is saved in the browser. **Copy link to this plan** makes a shareable
link when the page is hosted (GitHub Pages works as is).

## How it decides

- Must-haves are placed first, then nice-to-haves, in the order you added them.
  A mod that can't join the ones already placed is left out with the reason.
- Stable builds are preferred over beta and alpha, then newest. Older builds are
  tried when they avoid a conflict.
- Required libraries are added automatically. The library build an author links
  is treated as a minimum version.
- Quilt is assumed to run Fabric builds, which is usually but not always true.

It only knows what authors declare on Modrinth. Undeclared conflicts can still
happen, and mods published only on CurseForge aren't covered.

## Develop

`resolver.js` holds the compatibility logic, `mrpack.js` the modpack export and
`app.js` the page. Run the tests with `npm test` (Node 20 or later, no dependencies).
