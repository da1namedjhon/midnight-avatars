# Setup

| File | What it is |
|---|---|
| `start-app.ps1` | The way from nothing to the running app, and the way back. It fetches Node, installs the packages by `package-lock.json`, starts the app, puts a newer one in place, and takes away again what all of this has brought. |
| `fixed.json` | What it fetches: version, address, size and SHA-256. The script has the same values in it, for when it is pasted into PowerShell and has no file beside it. |

The script says at its top how it is used, and [SETUP.md](../SETUP.md) has the steps for people and for agents. The rest of the setup, the
voice, listening on this PC and Claude Code, is a page of the app, with commands in `server/setup/cli.ts`.

What it keeps to:

- One folder, `.midnight-avatars` in the user folder, and `node_modules` in a copy that somebody has fetched themselves. No administrator, and
  nothing is written to PATH or the registry. Only the entry in the start menu lies elsewhere, and it is made after a yes. The registry is only read:
  for the folders of OneDrive, and when the app is removed for which Linux lies where.
- A copy in a folder that OneDrive keeps does not run there, because every package would be uploaded. The app is installed from it, as with `-From`,
  and nothing is written or deleted in that folder. Where OneDrive is, its variables and its accounts in the registry say. When such a copy is
  started again and is another one than the installed one, it takes its place, as with `-Update`. The mark of the installed one says whether it is:
  a checksum of the path, the size and the time of each file and of `package.json`. A folder that somebody has begun to delete is not another one.
  It asks before an older one comes, and before something goes that was put into the installed one.
- In a window with administrator rights it asks before it installs, starts or updates, because everything started from there gets them too.
  The careful answer is no, also with `-Yes`.
- Nothing is unpacked before its size and its SHA-256 are right, and no script of a package is run.
- It can be ended at any moment and started again. A folder gets its name only once it is whole.
- It deletes and replaces only what it knows for its own or the app's, and names what stays:
  - `node` and `app`, also with `.new` and `.old`, go as a whole, but only with its mark in them, `made-from.txt`. The mark is the first thing in
    such a folder and the last to go, so one that was broken off is known as well.
  - In `models`, `tools` and `downloads`, what the app's own record names (`fetched.json`, see `server/setup/record.ts`) and what is still the same
    file, by its SHA-256. Beside that, what the app has built or fetched by half there, by its name.
  - The app's own Linux in WSL, `MidnightAvatars`, with everything in it. It is the app's only when its name, its folder and its id in the registry
    are those of the note, `face.json`, as `server/setup/face.ts` has it too. `wsl.exe` gets only `--terminate` and `--unregister`, each with that
    name, and is not started at all where Windows does not know this Linux or where WSL is not set up: there it would wait for a key. The note goes
    after the Linux, so removing goes on when it was broken off. The folder that WSL has made for it in the start menu goes when it is empty. WSL
    and every other Linux stay.
  - Everything else by its name, from the list at the top of the script. Whoever has the app or the script write something new into the data
    folder puts it in there. `verify-start.mjs` takes the names from the code of the app, as far as they stand there.
  - In the user's folder for temporary files, only the folders of a talk that was broken off, by their names in `server/talk/temp-folders.ts`,
    and none that a running process uses.
  - It does not go through links. One in the data folder stays, and a `node_modules` that is a link is refused before npm runs.
- It never touches a Claude login.

To work on the app itself, use `npm ci` and `node server/app/main.ts` with a Node 24 of your own: this script leaves out what only the tests
need. Better not `npm start`, because npm looks for programs in the folders above the app before it takes your own.
`node tests/setup/verify-start.mjs` checks the script. It has a small program that stands in for `wsl.exe` and a key of its own in the registry, and
never touches the real ones, and another one that has Windows keep a folder in a cloud as OneDrive does. After a change in `fixed.json`, change the
values in the script as well.

In a release lie the app as a zip and this script. The script there has the address, the size and the SHA-256 of that zip in it, and is what the
one line in the README fetches. Here they are empty, because a zip cannot have its own checksum in it.
