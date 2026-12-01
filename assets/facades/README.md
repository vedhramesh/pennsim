# Facade photos

Make a folder per landmark, named by its slug, and drop photos in:

```
assets/facades/college-hall/north.jpg
assets/facades/fisher-fine-arts/west.jpg
```

Slugs: college-hall, fisher-fine-arts, van-pelt, irvine, houston-hall, quad, harnwell, harrison, rodin, franklin-field.

Name each photo after the direction the wall faces (north/east/south/west, or nw/ne/sw/se). Shoot it
as straight-on as you can, in flat light (overcast is ideal; harsh shadows get baked in).

To straighten out perspective, open `tools/facade-picker.html` in a browser, load the photo, click
the wall's four corners and paste the JSON it prints into `facade.json` in the same folder.

Then run `npm run assets` and reload the game.
