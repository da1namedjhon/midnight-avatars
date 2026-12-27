# Setup

**This is an early version.** One line fetches and starts it, or you download its folder yourself. Both are below. One file of [the face](#the-face) and
the films of [the avatars](#the-avatars) come along in its folder `files`.

## For people

You need Windows 10 or 11 with 64 bits, about 4 GB of room on the drive while the app is put there, and an internet connection. The avatars that move need more, see
[The face](#the-face). Everything else works without them.

Use an ordinary PowerShell window, not one that runs as administrator. Whatever is started from a window gets its rights, also Claude Code and
every command it runs. If the window has administrator rights all the same, the script says so and asks before it goes on.

1. **Get the app.**
   - **With one line:** open PowerShell and paste this:

     ```
     irm https://github.com/da1namedjhon/midnight-avatars/releases/latest/download/start-app.ps1 | iex
     ```

     It puts the app into `%USERPROFILE%\.midnight-avatars\app`, after it has checked its size and its SHA-256. That the address begins with
     `https://` is all that protects the script itself on its way to you, so paste no other line. You can read the script first: it is `setup/start-app.ps1`
     here, and the one of the release has only the address and the checksum of the app in addition.

   - **Or by yourself:** fetch this repository, with **Code** and **Download ZIP** on GitHub (about 960 MB, then unpack it) or with `git clone`, into a folder
     inside your own user folder, such as Documents. A folder directly under `C:\` can be changed by every user of the PC, and what they put there would run
     with your rights. In that folder, double-click **Start Midnight Avatars**. It makes an entry in the start menu too. The same without a double click, in
     PowerShell:

     ```
     powershell -ExecutionPolicy Bypass -File setup\start-app.ps1
     ```

     If OneDrive keeps that folder in the cloud, as it often does with the desktop and Documents, the script puts the app into
     `%USERPROFILE%\.midnight-avatars\app` by itself and starts it there. You can delete the unpacked folder then. It is best not to unpack into
     a folder that another cloud program keeps, such as Dropbox or Google Drive: that is not noticed, and thousands of files would be uploaded.

2. **Wait a few minutes.** The script fetches its own Node and the packages of the app, and starts the app. Without the double click it asks
   whether you want an entry in the start menu. When it is broken off, start it again: it goes on where it was.
3. **The page opens in your browser.** It looks at your PC and says of each part whether it is there, missing or not possible,
   and why. Size and licences stand beside each. At first all is ticked that your PC can have: untick what you do not want, and press Install.
   For private listening you choose one of two models. Their good and bad sides stand beside each other, and the better one for your PC is marked.
   A green note says how long a step takes when it is a long one.
4. **Claude Code.** When you have it already, on Windows or in WSL, the page finds it. That can take some seconds in WSL. When it is in both, the page
   says which one the app uses, and has a button for the other. Without one, press **Install Claude Code**, also when you have the extension for
   VS Code, which is not enough by itself. The page opens Claude Code in a window of its own. Sign in there if you have not yet, and answer its
   question whether you trust the folder. The app never sees your login. Without a Claude plan you can use
   [a key of your own](#a-key-of-your-own) instead.
5. **Choose** the folder it may work in, with **Browse** or by its path, and how much it may do without asking.
6. **Allow the microphone** in the browser, and talk. If you only want to type, choose **Nobody** at the question who listens to you. The microphone
   then stays closed. You can change that at any time in the voice settings, under **Microphone**, with the switch **Whisper, speech to text**.

The app ends when you close its window or press Ctrl+C in it. The same command starts it again, and then fetches nothing.

### A key of your own

The app is made for a Claude plan, and uses the sign-in of your Claude Code. If you have an Anthropic API key instead, or another sign-in that
Claude Code takes from an environment variable, it can use that:

1. **Set the variable** as Claude Code's own guide says, for example `ANTHROPIC_API_KEY`. There is no field for a key in the app.
   - *Claude Code on Windows:* among the environment variables of your Windows account. Then start the app again.
   - *Claude Code in WSL:* with `export` in `~/.bashrc` or `~/.profile` there. One that is set on Windows gets in only when your own `WSLENV` names it.
2. **Tick "Use my own key"** on the setup page, at Claude Code. The box is there when the page finds such a variable, and shows its name, never what is
   in it. After you have set one in WSL, wait a minute and load the page again.
3. **Answer Claude Code's question.** It may ask once, in its own window or terminal, whether it may use the key. The app does not answer that for you.

From the next talk on Claude Code bills that key instead of your Claude plan, for the talk and for the work. Without the tick the key does not
reach it, not even when it is in your profile in WSL. What you have set in Claude Code's own settings counts in any case. In WSL a talk starts
a little later with the tick, because your profile is loaded for it each time.

### Where everything lies

In `%USERPROFILE%\.midnight-avatars`: Node, models, settings, avatars and their memories, and in `linux` the Linux of the face, if you install
that. A copy that you fetched yourself stays where it is, and gets its packages in `node_modules`, unless OneDrive keeps its folder. The
script writes neither to PATH nor to the registry. Only for the face Windows notes there that the app's Linux exists, as it does for every Linux. A Node that you have already is
neither used nor touched.

The folders `node` and `app` in it belong to the script. Keep nothing of your own in them: they are replaced and removed with everything in
them. If something else lies where one of them has to go, the script leaves that alone and says so. Only a copy of the app that you have put
at `app` yourself is used as it is, and gets its packages there.

### A newer version

End the app first. For a copy that you fetched yourself, put the newer one in its place, for example with `git pull`, and start it as before.
When you start a newer one in a folder that OneDrive keeps, it takes the place of the installed one.
An app that the one line has installed, into `%USERPROFILE%\.midnight-avatars\app`, gets the newer one with the same line: it asks before it puts that in
place. With a copy that you have fetched, this does it, in that folder:

```
powershell -ExecutionPolicy Bypass -File setup\start-app.ps1 -Update -From <folder or zip of the newer one>
```

The old one stays until the new one is complete, and then goes with everything in its folder. When another program still uses that folder, the
old one stays whole, and the script says so. End the app and what else works in there, and start this again in a minute.

Your settings, avatars and memories are not touched, and neither is the Linux of the face. A newer app can need a newer part of the face. The
setup says so then. Install the face once more: that fetches and changes only what is new.

### Removing it

End the app first. Then double-click **Remove Midnight Avatars** in the folder of the app, which is `%USERPROFILE%\.midnight-avatars\app` after the one line, or run
this there:

```
powershell -ExecutionPolicy Bypass -File setup\start-app.ps1 -Remove
```

It says what it will delete and asks, and it asks separately whether your avatars and their memories stay. The folders `node` and `app` go
with everything in them, so take out first whatever you have put into them. Of the rest it deletes only what it knows for its own: by the
record of what the app has fetched, and by the names that the script and the app give their files.

If the face is installed, **the app's own Linux goes with everything in it**. In WSL it is called `MidnightAvatars`. The script says so before it
asks, and removes it only when its name, its folder and its id are those that the app has noted when it made it. When WSL cannot remove it, the
script removes the rest, says what to do, and ends with 1. The note stays, so the next `-Remove` goes on with it.

When the app was killed during a talk, folders with words of that talk can be left in `%TEMP%`: `midnight-avatars-check` and
`midnight-avatars-worker-` with six more characters. They go too, unless something still uses them. What stays there is named at the end.

These stay:

- **A Node of your own and Claude Code.** If you no longer need Claude Code, remove it
  [as Anthropic describes](https://code.claude.com/docs/en/setup).
- **WSL itself,** also when the setup has had Windows set it up, with every Linux of your own in it, and your file `.wslconfig`. If the app's
  Linux was the only one, WSL has none afterwards. If it was the one that `wsl` opens by itself, Windows chooses another of yours for that.
- **A Linux called `MidnightAvatars`, or a folder `linux`, that is not from the app.** It is named, and nothing is done to it.
- **Models and programs that you have put into `models`, `tools` or `downloads` yourself.** The app keeps a record of what it has fetched,
  `fetched.json`. Only a file that is in it and is still the same, by its SHA-256, is deleted, and besides those only what the app has built there
  (`audio-duck.exe`) or fetched by half (`….part`). Without that record every whole file in these three folders stays.
- **Anything else** that you have put into the folder, and links with what they lead to. It is named at the end.
- **A copy of the app that you fetched yourself**, with its packages. Delete that folder yourself.
- **What a killed talk has left inside WSL**, if you use the Claude Code there: folders in `/tmp` whose names begin with `midnight-avatars-worker.`.
  Usually nothing is left. An Ubuntu with systemd, which a new one in WSL has, empties `/tmp` when WSL starts anew, for example after
  `wsl --shutdown`. In another Linux look there yourself: `ls -d /tmp/midnight-avatars-worker.*`.

When it is broken off, or a file is in use, start it again: it goes on with the rest.

### What is checked, and what is not

- **Checked:** Node, the voice, Whisper, the models, and every file of the face, by a fixed size and SHA-256, before they are unpacked or used. The
  packages of the app are checked by npm against the checksums in `package-lock.json`, and no script of a package is run.
- **Not checked:** the script itself, a copy of the app that you fetch yourself, also one you give with `-From`, and a Whisper or a model that
  you put there yourself. They are used as they are. Over `https://` nobody can change them on their way, and more is not known.
- **Not checked again:** what lies in its place already. Another program of yours that changes it there is not noticed.
- **Claude Code** comes from Anthropic's own installer, over HTTPS. The app has no checksum for it.
- **WSL** comes from Microsoft, and Windows fetches it. The app has no checksum for it either.

## For agents

Without the app, begin with the one line [above](#for-people): it also starts the app and keeps running until that ends. Or fetch the folder.
Then run these in the folder of the app, in this order: Node and the packages, then the parts, then the app. All of them end with exit code 0
when it went well, and otherwise with 1 and a sentence that says why. If OneDrive keeps that folder, the first command puts the app into
`%USERPROFILE%\.midnight-avatars\app` and says so: run the others there.

| Command | What it does |
|---|---|
| `powershell -ExecutionPolicy Bypass -File setup\start-app.ps1 -Yes -NoStart` | installs Node and the packages if they are missing |
| `node server/setup/cli.ts check --json` | says what this PC can do, how each part stands, and how Claude Code does, for which it may start WSL and take up to a minute and a half; ends with 1 also when something is missing that the talk needs |
| `node server/setup/cli.ts install <part>… --yes` | installs parts: `talk`, `listening`, `listening-large`, `face`; goes on after a break. `--yes` agrees to their licences. With `face` comes the first avatar, in HD |
| `node server/setup/cli.ts avatars --json` | says which avatars come with the app, by their `id`, how each stands, and in `hd` how its HD does; ends with 0 |
| `node server/setup/cli.ts add <avatar>… --yes` | fetches avatars by their `id` and makes them ready, in HD; goes on after a break. For one that is there without its HD it brings that. The face has to be there first |
| `node server/setup/cli.ts prepare-windows --yes` | only for the face, and only where WSL is missing: Windows sets it up in a window of its own and asks for an administrator |
| `node server/setup/cli.ts remove <part>` | removes a part, without asking; with `face` the app's Linux goes with everything in it |
| `powershell -ExecutionPolicy Bypass -File setup\start-app.ps1 -Yes` | starts the app, opens the browser, and **keeps running** until the app ends |

More for the script:

| With | It |
|---|---|
| `-From <folder or zip>` | installs that copy into `%USERPROFILE%\.midnight-avatars\app` and uses it there |
| `-Update -From <folder or zip>` | puts that copy in the place of the installed one, whose folder goes with everything in it |
| `-Remove -Yes` | removes what the script and the app have put there, also the app's Linux with everything in it; avatars and memories stay |
| `-Shortcut` | also makes an entry in the start menu |

For `node` use `%USERPROFILE%\.midnight-avatars\node\node.exe`, which the first command puts there. In PowerShell that is written
`& "$env:USERPROFILE\.midnight-avatars\node\node.exe"`. Installing and removing parts, adding avatars, `-Update` and `-Remove` refuse while the app runs,
and while another command installs something. Where nobody can be asked, or with `-Yes`, the script takes the careful answer: no entry in the start
menu, avatars stay. `-Remove` without `-Yes` then deletes nothing.

**The face,** one step after the other. Each command ends with 1 and a sentence when it cannot go on:

1. Run `check --json` and look at the part with the id `face`. Its `state` says what is next, and its `why` says it for the user:

   | `state` | What to do |
   |---|---|
   | `missing` | go on with 2 |
   | `needs-admin` | ask the user, run `prepare-windows --yes` after a yes, and then look again |
   | `needs-restart` | ask the user to restart Windows with **Restart**, because **Shut down** is not enough. Then begin again with 1 |
   | `impossible`, `later` | tell the user the `why`, and stop there |
   | `failed` | tell the user the `error`, and run `install face` again; it goes on where it was |
   | `there` | nothing is left to do |

2. Name its size and its licences to the user, NVIDIA's among them. After a yes run `install face --yes`.
3. It runs for an hour or longer on a slow connection, and prints how far it is. Do not end it because it takes long. When it was ended all the
   same, the same command goes on from there.

These things stay with the user. Say what is to be done, and do not do it in their place:

- **Signing in to Claude Code.** Do not ask for a login, a key or a token, and do not look for one.
- **Whether Claude Code uses a key of their own.** That costs them money. `check --json` names the variable in `claude.key` when there is one, and the
  user ticks **Use my own key** on the setup page.
- **Agreeing to licences.** Name the parts with their licences, which `check --json` lists, and install them after a yes.
- **The window in which Windows asks for an administrator,** and when the PC is restarted.
- **The BIOS, the driver of the graphics card, and the file `.wslconfig`.** Say what the setup says about them, and change none of them yourself.
- **Claude Code's question whether the folder is trusted.** The user answers it in Claude Code's own window. Do not answer it, and do not
  change Claude Code's settings so that it is not asked.
- **The folder Claude Code works in, and how much it may do without asking.**
- **Deleting avatars and their memories.** The script asks for that in a window, and `-Yes` never means it.

Do not run the script in a window with administrator rights: Claude Code and all it does would have them too. Installing, starting and updating
ask first there. With `-Yes`, or where nobody can be asked, they change nothing and end with 1. Only the user can say yes to that.

Do not put an installation together from the pieces when the script says that something is not possible.

## The face

The face is a part like the others, only much larger: the engine that draws the avatars. It runs in a small Linux of its own that the app brings
into Windows. Talking works without it.

### What it needs

- Windows 11, or Windows 10 from version 21H2 on, on an x64 processor, with virtualisation switched on
- an NVIDIA RTX card, of the 20 series or later, with at least 8 GB, and a driver from version 572.61 on
- a PC with 16 GB of memory
- about 19 GB free on a drive inside the PC while it is installed, the first avatar included, of which it takes about 16 GB in the end; WSL needs some
  more when it is missing
- about 11 GB to download: an hour or more on a slow connection
- time to build the engines for your card: about 3 minutes on a fast PC, 15 to 30 on a laptop, where the bar can stand still for 10 minutes

The setup looks at all of this before it begins, and says what is lacking.

### Installing it

**Face** is ticked on the setup page at first, when your PC can have it. Press Install. In a terminal, in the folder of the app and while the app does not run, this does the same:

```
node server/setup/cli.ts install face
```

If you have no Node of your own, write `& "$env:USERPROFILE\.midnight-avatars\node\node.exe"` in the place of `node`, in PowerShell.

It goes by itself from there: the Linux, a look whether that sees your graphics card, the download, the programs, the engines for your card, a
short test, and the films of Vesper, the first avatar, with her HD last. You can stop it at any moment, and the same button or command goes on from there.

**When WSL is missing.** WSL is the part of Windows that runs Linux, and it is Microsoft's. Only when it is not set up yet, Windows has to do that
first. It asks for an administrator, fetches WSL, and has to be restarted. The button for it on the setup page is **Set up WSL**, and the command
is `node server/setup/cli.ts prepare-windows`. Choose **Restart** afterwards, because **Shut down** is not enough. Then start the app again and
install the face once more. When WSL is there already, nobody asks for an administrator.

### What it brings

**A Linux of the app's own,** called `MidnightAvatars`: Ubuntu Base from Canonical, unchanged. Its disk is one file in
`%USERPROFILE%\.midnight-avatars\linux`. The engine runs there as an ordinary user. This Linux cannot start programs of Windows.
Of your drives it sees only the folder of your avatars, in which it writes, and the folder `avatar-engine` of the app, to read. While the face is
installed it also reads what was fetched for that. The engine itself runs without a network. What all of this keeps out, and what it does not, is in [Security](SECURITY.md#the-linux-of-the-face).

**The files** are fetched by Windows and not by the Linux, each with a fixed address, size and SHA-256. The list is
[avatar-engine/files.json](avatar-engine/files.json). Ubuntu comes from Canonical, Python and the code of Ditto from GitHub, the models from
Hugging Face, and the packages for Python from PyPI, PyTorch and NVIDIA. NVIDIA's libraries are not open source and have terms of
their own. The setup shows all licences and asks before it fetches anything. [NOTICE.md](NOTICE.md) has the whole list.

**An engine of your own.** If you have the engine in a Linux of your own already, name that in `settings.json`, in the folder of the app's data. Under
`parts`, `voice-face`, the entry `distro` takes its name. The app then uses it, and the setup installs none. When the entry is empty, the app uses
`MidnightAvatars`.

### The avatars

The app comes with 13 avatars. [Avatars](docs/avatars.md) shows who they are. Vesper comes with the face by herself, the first time that you install
it. The others you choose on the setup page, under **Avatars** in step 2: press one or several, and then the button below. You can do that together with
the face or at any time later, also while you talk. **Choose an avatar…** in the voice settings, under **Add an avatar**, leads there.

The films of each one are taken from the folder `files` of the app, checked by size and SHA-256, and unpacked into your folder of avatars. That needs no graphics card. The page says
what each takes, with its HD: about 0.7 to 1.2 GB on the drive, and for Vesper 2.1 GB. The folder `files` stays as it is. When
it is broken off, press the button again: it goes on where it was, and a half one never shows as an avatar.

**All of them come in HD,** a sharp picture in full screen on the PC. It is ready-made, and your graphics card has nothing to do with it. Each avatar is there in
its normal picture first, so you can talk with it at once. Its HD is unpacked after that by itself, one avatar after the other, which takes about 1 to 5
minutes for each, and you can talk meanwhile. When you close the app, it goes on at the next start. Avatars that you had before get their HD in the
same way, as soon as you start the newer version. If it does not work, the avatar keeps its normal picture. The page then says why, and has a button **Try again**.
When a PC cannot keep up with HD, the app shows the normal picture by itself.

In a terminal, in the folder of the app and while the app does not run:

```
node server/setup/cli.ts avatars
node server/setup/cli.ts add jade zed
```

`add` ends when their HD is there as well. If only that did not work, it says so and ends with 1. The same command tries it again.

An avatar that you delete in the voice settings can be chosen here again. None comes back by itself, also not Vesper.

### When it does not work

You have an NVIDIA card that should do, and it still does not go. These are the usual reasons:

- **Virtualisation is switched off.** It is switched on in the BIOS, where it is called Intel VT-x, AMD-V or SVM. If it is on there, enter
  `bcdedit /set hypervisorlaunchtype Auto` in a terminal as an administrator, and restart Windows.
- **A company or a school manages the PC** and has switched WSL off. Only they can allow it.
- **The driver is too old.** NVIDIA's website has a newer one. Install it in Windows, and never one inside a Linux.
- **Some laptops do not give their card to WSL.** The setup finds that out before the large download. A newer driver from NVIDIA and `wsl --update`
  may help, and on some nothing does.
- **Your file `.wslconfig` holds something back.** The face needs 8 GB of memory and 2 GB of swap there, and no line `gpuSupport=false`.
- **The folder of the app's data is compressed or encrypted by Windows,** or a program that looks for viruses guards it.

### Removing only the face

Press **Remove** beside it on the setup page, or run `node server/setup/cli.ts remove face`. The Linux goes with everything in it, and so does
what was fetched for it. Your avatars and their memories stay, because they do not lie in it. With `-Remove`, the whole app goes, see
[above](#removing-it).

By hand, for when neither of the two can do it any more:

```
wsl --unregister MidnightAvatars
```

**This deletes the Linux of that name at once, with everything in it, and does not ask.** Write the name exactly like this: with another name it
deletes another Linux. Afterwards, `-Remove` takes away the rest.
