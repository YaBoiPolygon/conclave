Build a to-do page. Plain HTML, CSS and JavaScript, opened through `index.html`, no libraries.

- A text field labelled `New task` and a button `Add`. Enter also adds. Spaces at both ends are cut. Empty tasks are not added. A task whose text already exists, ignoring letter case, is not added, and the page shows `Already on the list`. That message goes away with the next successful add.
- Each task has a checkbox labelled with its text, and a button named `Delete ` plus its text, for example `Delete Buy milk`.
- Text such as `<b>x</b>` is shown exactly as typed.
- The page shows `2 open, 1 done`, also with zeros, and always for all tasks.
- Filter buttons `All`, `Open` and `Done`. The chosen one has `aria-pressed="true"`. With no task to show, the page says `Nothing here`.
- `Clear done` deletes the finished tasks.
- After a deletion, an `Undo` button brings back what was last deleted, in its old place and state. It is there only while there is something to undo. Adding a task removes it.
- Tasks survive a reload (localStorage).
- It must work by keyboard and on a phone, and pass automated accessibility checks.
