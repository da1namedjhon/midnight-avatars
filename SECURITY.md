# Security

This app lets an AI work on your PC while you talk to it. Know what that means before you use it.

## What the background worker may do

The worker is a full session of your own Claude Code. It can read and change files, run programs and use the web, with the
rights of your user account. Started from a window with administrator rights it would have those too, so the setup asks before that.
The folder you choose is where it starts, not a fence around it.

How much it does without asking is your choice, in the setup. The choices are permission modes of Claude Code, and one counts
from the next talk on:

- `auto`, unless you choose another: Claude Code decides by itself which actions go through, and asks about others. That is
  convenient, and it is the widest door in this app. It can be wrong.
- `acceptEdits`: it changes files in its folder without asking, and also makes, moves and deletes them there. It asks before
  other commands.
- `default`: it asks before every change, and before every command that does more than read.

Its modes that ask nobody cannot be set here. Not every version, model and plan of Claude Code offers `auto`; without it, it
asks before every change, and you are told. Two things can still make it ask less than you have chosen. What is allowed in
Claude Code's own settings and agents, yours or those of the project it works in, counts in every mode. And in its terminal you
can change the mode of that session yourself, with Shift+Tab.

Whatever you choose:

- Point it at a folder whose contents you can restore, for example one under version control.
- Do not let it work where passwords, keys or other people's data lie.
- Text it finds, on web pages or in files, can try to mislead it.

When it asks, the app itself tells you, in fixed words, and only you can answer: by one of a few exact phrases, by a button, or by a
key in its terminal. The Claude you talk to cannot agree for you. A spoken yes counts only if one request waits, you have heard it
to its end, nothing was said since, and it is at most a minute old. By voice you can allow only what can be said in full: a short plain
command, one file in the work folder, a web search, or a web address without a query. All else needs a button or a key, and so do quotes,
an option with a capital letter, more than 20 digits, and a file whose path has a part that begins with a dot. Of a change to a
file, voice and buttons name only the file; what would be written there is shown in the terminal.

What sounds alike is told apart only on the screen, such as `request` and `reqwest`, or `a.txt` and `A.txt`. Look there before you say yes.

The app does not know who speaks: anybody in the room can say yes. "Allow by voice" in the setup turns that off.

## Whether you trust a folder

A folder can hold instructions and settings that Claude Code follows, and some of them start programs. So before it works in a
folder for the first time, it asks in its terminal whether you trust what is in there. The app tells you when that question is
on the screen, and waits. It never answers it for you, and does not write the answer into Claude Code's files.

Claude Code asks this only in its terminal, and not where the app shows its work as a plain log. The app sees to it that this is
no way around the question:

- In a folder where it has not yet seen Claude Code start in a terminal without asking this, no work begins without one. Tasks wait for it, and for
  your answer. The app keeps a list of its own of the folders where that has happened, and does not look into Claude Code's
  files for it. In those, a talk begins with the log, until the terminal is up and nothing is being worked on.
- Where there can be no terminal, no work begins in another folder before you have told the app that you trust what is in it.
  You do that in the setup, beside the folder. It counts for this one folder, and is gone when you choose another.
- After a no to Claude Code, nothing is done there, and both are taken back. The next task has it ask again.

A yes also holds for what comes into the folder later. The Claude you talk to, and the test of the terminal, run in folders of
the app and not in yours.

## What the voice you talk to may do

It has two tools, searching the web and reading web pages. It cannot open your files or run anything. To get work done it
hands the task over to the worker.

- It opens a page only if a search has returned that exact address, or if you have named the site, and then without a query. It never
  opens an address of this PC or of your home network.
- In a reply in which it has used the web, or been given text that was found somewhere, nothing it writes is carried out as an order.
- From then on it hands over work only when your own words ask for something, or say yes to what it has just asked. That goes by the way
  you say it, so an everyday request such as "open the window, please" can count as well.

What remains:

- A text can still mislead it about what a task says. The app does not compare what you asked for, or said yes to, with the task that is then
  handed over. Look at the task on the screen.
- The words of a search can carry something of your talk.
- A misled avatar can write a wrong line into its diary. Later talks are given that as a note, not as an instruction.
- A site can change where its name leads after the app has checked it.

## Who can reach the app

Only the PC it runs on, and there only the browser that the app has opened its page in. The server listens on `127.0.0.1` alone,
and refuses requests that came through a proxy or were sent by another website.

Every user who is signed in to a PC can reach that address. So the app makes a new key each time it starts. When it opens the page it
hands your browser two things made from that key, in a way that is of no use a second time: a cookie, and a secret that only this page
has. Without both nothing in the app can be used, apart from what is named below. You see nothing of it. A page that is still open from
before, or a bookmark, says that you should start the app again: it opens the page.

A browser shows a cookie to every server at `127.0.0.1`, whatever its port, and any website can send your browser to one, such as that of
a container or of another user of this PC. So the cookie alone opens only the files of the page, the still pictures of your avatars, and
the published files that hear speech begin. All else needs the secret, which browsers keep apart by port.

What this does not keep out:

- Programs that run as you, and administrators of the PC. They can read the key in the folder of the app's data, and could do
  without the app whatever it can.
- A program that had the port of the app before it, and that your browser has opened. It can have left something in the browser that takes
  the place of the page. If you think so, close all tabs of `127.0.0.1` and clear what the browser keeps for it, before you start the app.
- Whoever can read the history of your browser finds the secret of the last start there. It counts until the app ends, and only together
  with the cookie.

Every program on the PC can find out that the app runs, and that Whisper does, but not use them.

This version has no access from a phone or another computer. Do not make one with a tunnel, a proxy or port forwarding:
whoever reached the app could have the worker do anything it can do.

## The Linux of the face

If you install the face, what draws it runs in a small Linux of the app's own inside Windows. It is made of many programs of others, and this
keeps them apart from most of your PC:

- The engine runs there as an ordinary user, not as the administrator of that Linux.
- It cannot start programs of Windows. Of your drives it sees only the folder of your avatars, in which it writes, and the folder `avatar-engine`
  of the app, which it cannot change. While the face is being installed it also sees what was fetched for that, and cannot change it.
- The engine, and what prepares an avatar, are started without any network.
- Nothing is fetched from inside. Windows fetches the files, and each is checked by its size and SHA-256.

It is not a wall around the app:

- The app itself runs in Windows as you, and can do what you can. So can the background worker.
- In the folder of your avatars the engine can read and change everything, their memories included. It does not reach the settings, the app, or the
  Node that the app runs with. The checksums are what stands against an engine that somebody has tampered with.
- All Linuxes in WSL share one virtual machine and its memory. The administrator of another Linux of yours could reach into this one.
- Only the engine is without a network. The Linux around it has one, as every Linux in WSL.
- Programs that run as you can open this Linux and change it, also as its administrator.

## Your login

The app starts the Claude Code that you installed and signed in to yourself. It has no login of its own, does not ask for
one, and does not read Claude Code's credentials.

A key of your own that is set as an environment variable, such as `ANTHROPIC_API_KEY`, does not reach Claude Code from the app unless you
tick **Use my own key** on the setup page. Then it does, and like in a terminal everything that Claude Code starts can read it too: the commands
it runs, its hooks and its MCP servers. The app gives it to none of its other programs. It writes it into no file, log or command line, and
tells the page only the name of the variable. What Claude Code prints in its terminal is its own: when it asks about a key, it may show the
end of it there. Other variables that look like keys or passwords are not passed on in either case. In WSL your own profile sets what it sets,
and there the app takes out only the keys for Anthropic.

## Reporting a problem

Report it in private, not in an issue or a pull request: on the
[Security page](https://github.com/da1namedjhon/midnight-avatars/security/advisories/new) of the repository on GitHub, with
**Report a vulnerability**. You need a GitHub account. Only you and the maintainer can read it.

Say which version you have, what somebody could do with it, and the steps that show it. Leave out keys, private talks and other
people's data. This is one person's project, so an answer can take some days. Please wait for the fix before you write about it
in public.
