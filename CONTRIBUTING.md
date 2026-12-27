# Contributing

Thank you for wanting to help. This is a project of one person, so answers can take a while.

## Before you start

- **A fault:** open an issue. Say what you did, what you expected and what happened, and name your Windows version and graphics card.
  Take names, paths and keys out of logs first.
- **A security problem:** not in an issue. See [SECURITY.md](SECURITY.md).
- **Something larger:** open an issue first and wait for an answer, so that you do not work for nothing.

## How a change gets in

1. Fork the repository, make a branch, and open a pull request against `main`. There is no other branch to aim at.
2. Keep it to one matter. A small change that is easy to read gets in sooner.
3. The owner reads it, with the help of an AI, and may ask questions. Nothing gets in without the owner's approval, and a new
   commit after an approval needs a new one.

## What is looked at

This app listens to a microphone and lets an AI work on people's PCs. So every line is read **before** anybody runs it, and
these need a good reason:

- a new package, model or download. State its licence, a fixed version and, for a file, its SHA-256
- a new address on the internet, or anything sent there
- starting programs, and reading or writing outside the app's folders
- changes to who can reach the app, to what Claude Code may do, or to what the avatars are told

These are not accepted:

- code that was packed, shortened or encoded so that it cannot be read
- programs and libraries as binary files
- anything that touches a Claude login, or passwords and keys of any kind
- statistics or tracking
- pictures, voices or names of real people, and works of others without a licence that allows this use

## Checks

```
npm run check
npm test
```

The tests open some small windows for a few seconds. Say in the pull request which ones you ran, and what they said. Write texts for users in plain words.

## Licence

What you contribute is published under the [MIT License](LICENSE), like the app itself. Contribute only what is yours to give.
