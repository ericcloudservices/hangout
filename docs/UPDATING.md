# Updating Hangout

When Claude makes changes to the game, you get them as one or more `.patch` files.
You don't need to open or edit them: the update script does everything.

## On your main computer (the one with the project folder)

1. **Drop the patch file(s) into the `updates/` folder** inside the project.
   Several at once is fine: they're applied in name order (`0001-…`, `0002-…`).
2. **Run the update script** in a terminal, from the project folder:
   ```bash
   ./scripts/apply-updates.sh
   ```
   Each patch becomes its own commit, and the patch file is moved to `updates/applied/`,
   so the inbox stays empty and the project folder stays tidy. Git ignores both folders.
   A patch you already applied is noticed and just moved to `updates/applied/`.
3. **Restart the server** (Ctrl+C, then `npm start` or `npm run share`).
   If the script says so, run `npm install` first.
4. **Push to GitHub** so your other machines get it:
   ```bash
   git push
   ```
   (Or do steps 2 and 4 together: `./scripts/apply-updates.sh --push`.)

### If something goes wrong

- **"You have changes … not committed yet"**: you (or something) edited project files.
  Run `git diff` to see what changed. `git stash` puts the changes aside (and `git stash pop` brings them back),
  or `git commit -am "My changes"` keeps them. Then run the script again.
- **"could not be applied"**: the script undoes that patch, so your game is left as it was. Copy the
  error it prints and send it to Claude, along with the patch file name, and you'll get a fixed patch.

## On the Linux laptop (the always-on server)

You don't need any patch files there. Just pull from GitHub and restart:

```bash
cd ~/vrgame          # or wherever the project lives
git pull
npm install          # only if the update notes say package.json changed (harmless otherwise)
sudo systemctl restart hangout
```

## Even easier: connect GitHub to Claude

Once your GitHub repository is connected to Claude, Claude can push updates straight to GitHub.
Then there are no patch files at all: on any machine, `git pull` and restart the server.
