# Hours

A very small hour tracker. Press a button to log a set amount of time, or run a
timer. The button also lives on the iPhone Home Screen as a
[Scriptable](https://scriptable.app) widget, where one tap logs time without
opening anything.

**The button rule:** a press logs the interval (30 minutes by default) and
covers you for that long. Pressing again before it is up logs nothing.

The timer can be paused and runs on the device that started it. A work timer
leaves out any minutes a button press already covered, so using both never
counts time twice. Stopping one that ran over six hours asks for the right
length first, in case it was forgotten.

Tap an entry to edit it. Deleting one can be undone for a few seconds.

Time can also be added by hand for today or any past day. Timed and manual
time can be marked as **Meeting**, which has its own total and never counts
towards the work hours or the widget.

**New month** sets the running totals back to zero. Nothing is deleted: earlier
periods stay in the list with their totals, and the latest reset can be undone.
**Copy** puts a period's totals and daily breakdown on the clipboard as text.

## Set up the widget

Needs iOS 17 and an up-to-date Scriptable.

1. In the app, open **Settings** and tap **Copy script**. In Scriptable, create
   a script, paste, and name it `Hours`. The name matters: Connect looks for it.
2. Back in the app's settings, tap **Connect**. If Scriptable opens without
   asking to connect, run `Hours` there and tap **Connect to the app**. Skip this to try the widget on
   its own; presses stay on the phone and sync once you do connect.
3. Add a small Scriptable widget to the Home Screen, then edit it and choose
   `Hours` as the script. The rectangular and circular Lock Screen widgets work
   the same way; the one-line widget above the clock only shows today's total.

On the Home Screen widget, ↻ fetches changes made in the app, and the arrow
beside the button takes back the current press. Medium and large sizes also
show the total since the last **New month**.

While a press covers you, the button counts down. iOS decides when widgets
redraw, so the timer may run past zero and start counting up before the button
changes back; tapping it then still logs. For an alert at that moment, run the
script inside Scriptable and choose **Notify me when time is up** (off by default).

Tapping the widget anywhere else opens the app in the browser. A fork needs
its own address in `APP_URL`, at the top of the script.

Run the script inside Scriptable for a menu: log, undo the last press, notifications, preview,
disconnect, and (while not connected) change the interval. Once connected, the
interval comes from the app's settings. Running it from Shortcuts counts as a
press.

Connect hands the widget the app's sign-in credential, which it keeps in the
iOS keychain. Connect again after switching accounts in the app. The widget
says **Reconnect** if the credential stops working.

## Run it locally

No build step and nothing to install. Serve the folder over HTTP:

```
python -m http.server 8000
```

Then open http://localhost:8000. GitHub Pages serves the live copy from `main`.

## Files

```
index.html            page markup
styles/styles.css     styling
src/app.js            state, painting, button handlers
src/hours.js          the button rule, totals, formatting
src/firebase.js       sign-in and Firestore
scriptable/Hours.js   the widget, self-contained
sw.js                 service worker, so the app opens offline
firestore.rules       security rules
```

`scriptable/Hours.js` has its own copy of the button rule and the Firebase
project id, because a Scriptable script has to stand alone. Change both places.

## Data

```
users/{uid}/entries/{id}    { startedAt: epoch ms, minutes, source: "button" | "timer" | "manual" }
users/{uid}/meetings/{id}   the same, for meeting time
users/{uid}/settings/app    { intervalMinutes, resets: [epoch ms] }
```

Meetings are a separate collection because the widget sums everything in
`entries`.

Without a Google sign-in the app uses an anonymous account tied to the browser,
so clearing site data loses the hours. Signing in links that account and keeps
them.
