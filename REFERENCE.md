# Gameplay & technical reference

[← Back to Midnight Cruise](README.md)

Detailed controls, chase mechanics, audiovisual design and development tools. For the player-facing introduction, see the [README](README.md).

## Play online

### ▶ https://leozhang8654.github.io/midnight-cruise/

It opens in a current Chrome, Edge, Safari or Firefox, on desktop or phone, and nothing needs installing.

**On phones and tablets** the game uses a lighter render path: cheaper speed blur, sharpening and chroma smear in the VHS pass, a lighter title shadow, one star layer instead of two, and no title or neon passes while those are off screen. It starts at a lower resolution and, on a slow device, steps down within a second or so (two extra steps below the desktop's lowest), then stays at the level that runs smoothly. Desktop browsers keep the full path, and their picture is unchanged frame for frame.

**The title screen** shows the chrome MIDNIGHT with the neon *Cruise* lit under it (it stutters alight as the tape starts), the 1986 plate and START DRIVE.

**Also on itch.io:** https://leo8654.itch.io/midnight-cruise. It's free and plays in the page, with screenshots and a store description. The itch.io copy is a snapshot: it updates only when a new zip is uploaded there, so the GitHub Pages link above is always the newest build.

- **One file.** The live site is a single self-contained page, `docs/index.html`, with all code, fonts and samples inlined. A browser can't end up with a mix of old and new files.
- **Always the latest version.** GitHub Pages republishes it on every push to `main`, usually within a minute or two. Each time the page opens, it compares its build id with `version.json`, which is fetched uncached. If a newer build is live, the page reloads itself once.
- **If it can't start**, for example because a download was cut off or WebGL is unavailable, the page shows the reason and a RELOAD button in place of an unresponsive START.

**If you hear nothing:**
- Open the page in a normal browser window (Chrome or Safari). An app's built-in preview pane may not play sound.
- When the browser blocks or suspends audio, an amber dot shows on the gear key, and the settings panel's LCD says `NO AUDIO` or `TAP TO RESUME`. Any click or key press resumes audio. Also check that the tab isn't muted and the deck's volume slider isn't at zero.
- `?audio=compat` forces the ScriptProcessor fallback. It runs the same synth on the main thread for browsers without AudioWorklet.

## Controls

The car drives flat out by itself and has no brake. You steer and fire nitro.

| Action | Mouse / touch | Keyboard |
|---|---|---|
| Start (also enables audio) | **START DRIVE** | `Enter` / `Space` |
| Skip the intro (it opens the first start of a visit) | **SKIP INTRO** (top right) | `Esc` / `S` |
| Change lane (three lanes) | tap or click the left / right half of the scene | `←` `→` or `A` `D`, one lane per press |
| Nitro, once the energy has charged it | **NITRO** (its ring fills as it charges; its pips are the charges in stock) | `↑` (forward) or `Shift`; `W` and `T` also work |
| Pause | the pause key (top right) | `P` or `Esc` |
| In the pause menu | **RESUME** · **RESTART** · **HOME** | `P` / `Enter` · `R` · `H` |
| After a crash | **REWIND 3 S** (needs a spare tape) · **NEW RUN** · **HOME** | `R` · `N` · `H` (`Enter`: rewind, or a new run when no tape is left) |
| On the home screen | **START DRIVE** | `Enter` / `Space` |
| Settings (the NITE·DECK: music, volume, colours, difficulty) | gear key, top right; it pauses a run | `O` opens, `Esc` closes |
| Music play / pause, mute, volume | settings panel | `M` toggles mute |
| Colours | settings panel: A SUNSET · B BLUE HOUR · C AFTERGLOW · D LAGOON | `1`–`4` |
| Automatic colour change | settings panel **AUTO** key (on by default; its bar fills towards the next change) | — |
| Difficulty: the threat level a run starts at | settings panel **DIFFICULTY** slider, LV 0–20 (ROOKIE 0–3 · STREET 4–7 · WANTED 8–13 · MOST WANTED 14–20; the stars show the wanted level a run never drops below). A run that starts higher also starts at the speed and gear a run from level 0 has by then (LV 8: 358 MPH in gear 6, like a run 2:40 in); the note under the slider says which. It applies from the next run, is remembered in this browser, and the level still climbs one every 20 s from there | — |

The cassette deck is the settings panel: it is off the screen until you press the gear key, and nothing of it sits over the road while you drive. If your OS asks for reduced motion, the site switches to a reduced-motion presentation. You can force it with `?reduced=1` or disable it with `?reduced=0`.

## The opening

The first start of a visit plays a 26-second film in six shots, cut on the bar lines of its score; the last shot is not cut away from but tilts up into the searchlight, and the title shot comes down out of the same white (**SKIP INTRO**, `S` or `Esc` cuts it to a 0.4 s fast-forward). It is letterboxed, and three lines are typed over it: where and when, then what the police radio says.

| At | Shot | What happens |
|---|---|---|
| 0 s | ROAD | The empty beltway, the lens on the asphalt. The PHANTOM goes through the frame; two cruisers after it, their lights washing over the picture. |
| 4 s | TRACK | Alongside at speed on a long lens: the car, the police behind it, a truck wiping the frame. He goes round a saloon and pulls away. |
| 8 s | AIR | From above the helicopter: its searchlight hunts across the lanes and finds him. |
| 12 s | BUMPER | From the cruiser on his tail, through the traffic: three swerves, three close passes. |
| 16 s | FRONT | Head on, long lens: him, and everything that is after him stacked up behind. The searchlight swings into the lens. |
| 20 s | TITLE | The searchlight's white dissolves into the wide shot and the title glides in from the distance. He lifts off, the cruiser closes on his bumper, the controls come up, and the drive starts from exactly that picture: POLICE! PULL OVER, then FLOOR IT. |

The score is thirteen bars in A minor at 120 BPM: a pedal bass, a ticking hat and a four-note figure that climbs a semitone at a time and falls back, with a hit on every cut and a wind-up into the title. Under it each shot has its own sound: the engines going by the standing lens, the sirens, the rotor.

## The game

**How a run goes.** Every run opens with a police cruiser on your bumper ("POLICE! PULL OVER"). After a second you floor it and the cruiser drops back, but it follows you for the whole run: you hear its siren and see its lights at the bottom of the screen. All traffic drives in your direction at a little under half your cruising speed (64 MPH at the start, 124 as top gear engages), and each lane has its own pace: the left lane is about 7 MPH faster than the middle, the right lane 7 slower, so cars overtake each other all the way to the horizon. A row of traffic starts out strung along the road and closes up as you reach it, but nobody drives exactly abreast: the vehicles of a row arrive a car length or two apart. Everyone is driving: cars drift a little in their lanes, steer into lane changes and lean as they do, their wheels turn, and their tail lamps streak the road behind them. Each press moves the car one lane, in about 0.2 s.

**What is on the road**

| Thing | What it does |
|---|---|
| MONOLITH saloon, NOMAD estate | Car-sized: blocks a lane. The saloon is a long flat-sided slab with a bar of red light across its tail and bracket lamps at its front corners; the estate a square off-roader on lugged tyres with flared arches and cargo on its roof. Four paints each. |
| RELAY van, MULE pickup | A little longer and taller: a dark cab carrying a pale cargo pod with an arch of red light round its doors, and a six-wheel utility truck with an orange tube frame. |
| LEVIATHAN truck, ORBIT coach | Twelve units long: blocks a lane for longer. A dark banded container behind an angular cab with a visor of cyan light, or a lilac coach with glass its whole length. |
| FIREFLY taxi | A tall yellow pod round black glass, a lit TAXI sign, two rings of red light at the back. Drives in the middle lane, signals, then steers across to one side as you close in (nose first, leaning out of the turn), and is in its new lane about half a second ahead of you. At level 0 it signals for 0.45 s and takes 0.85 s to cross, starting 1.8 s before you reach it; every level shortens both (to 0.12 s and 0.5 s), so later it starts 1.1 s out. |
| Merging car or van | From third gear, and more often as the threat level rises: a car or van in a side lane signals and merges into the middle as you close in, timed like the taxi. |
| Rolling roadblock | From two stars: two police cruisers in echelon, lights on, snaking across their lanes, a warning sign over each. They brake as you come up. One lane is left — and when a cruiser is in the middle lane it usually (half the time at two stars, 60 % from three; that pair does not brake) signals with chevrons and steers across into that open side lane, so the middle becomes the way through. |
| Weaving cruiser | From two stars: one cruiser swinging between the middle lane and one side; chevrons over the two lanes show which way it is steering. About 1.2 s before you reach it, it takes the lane it is heading for and the sign over that lane turns into a warning triangle. At three stars a second cruiser may hold the third lane. |
| Cruiser that cuts you off | From four stars: a single cruiser in the middle lane that waits until you are 1.8 s away (1.1 s at the highest levels), looks which lane you are in, and cuts across into it. The lane it leaves is your way round. If you are behind it in the middle it stays and brakes. |
| Energy cells | Mark the open lane. Each adds score, plays a soft pickup sound and charges the nitro. The **ENERGY** panel at the top left shows how many you have picked up this run; the bar under the number is the nitro's charge, with the cells still needed ("17 TO NITRO"). |
| Cells and traffic | Cells never sit under a vehicle. Each line watches the next 0.9 s of traffic around it; when a car is about to drive over it (it catches up, wanders or changes lanes), the line slides across to a lane that stays clear. If no lane is clear, the cells that are in the way fade out where they are and cannot be taken. |
| Nitro charge | There are no pickups for it on the road: the energy cells charge it. 50 cells fill one charge at the start of a run and every threat level adds a tenth, up to 75 cells from level 5 on: the nitro stays plentiful for the whole run. A run starts 30 % charged, and up to three charges are kept. Cells taken while a burst is burning still score but charge nothing. For a driver who takes most of the cells that is a charge about every 25 s at first and about every 40 s from then on. |
| Nitro, on screen | The NITRO button's ring fills as the energy charges it and shows the percentage. A full charge pops a gold **+1 NITRO n/3** tag out of the button and lights a pip. During a burst a gold panel over the controls shows **NITRO BOOST ×2 SPEED · SMASH THROUGH** and a bar that drains over the 5.6 s the burst lasts; the speedometer turns gold. |

**Two lives**

- You start every run with two lives (the hearts beside the stars).
- **Any hit takes one**: driving into the back of a vehicle (you plough through it and lose speed), a sideswipe (you bounce back to your lane), the grappler, the interceptor, the helicopter.
- With one life left the pursuit car sits off your rear quarter **for good**, its grappler runs come sooner, and the next hit ends the run: wrecked if it was a vehicle, busted if it was the police.
- **A nitro burst shakes it off and gives the life back.** So a charge in stock is your second chance: spend it on points, or keep it. The game says so once, quietly: NITRO SHAKES THEM OFF shows under the stars for four seconds after the hit, a charge filled on the last life says FIRE IT TO SHAKE THEM OFF, and the nitro button wears a pink ring while you hold one.
- **Higher up, not every burst does.** From level 15 a burst gives the life back only if another burst has been fired since the last one that did (every second burst), from level 30 two others (every third). Bursts fired with both lives intact count, so using the nitro for speed and points never wastes the rescue. The hint after a hit says how many it takes (TWO NITROS SHAKE THEM OFF), and the NITRO button wears its pink ring only while the charge in stock will give the life back.
- After a hit nothing new attacks you for two and a half seconds, and a warning or a searchlight lock that was still running is called off: with two units on you, one mistake still costs one life.

**After a crash** the tape is ejected and the results screen comes up (see below). It offers two things: **REWIND** spends a spare tape (every run starts with one; more are picked up on the road, see below). It runs the last three seconds backwards, road, traffic and all, and puts you back as you were then, lives included: usually on your last life, with the police on your tail, and 2 s of invulnerability to get clear. **NEW RUN** starts the next run there and then: the tape rewinds and winds on, and about a second later you are driving. **HOME** goes back to the home screen. The 26-second intro plays only on the first start after the page is opened (**SKIP INTRO** cuts it to a 0.4 s fast-forward); a start from the home screen after that, **NEW RUN** and **RESTART** in the pause menu all go straight into the run.

**Wanted level: five stars**

| Stars | You get there by | What the police add |
|---|---|---|
| ★ | a run starting at LV 0 begins here | One cruiser follows you. |
| ★★ | hits (a sideswipe, a crash or ramming a cruiser with nitro is half a star each), or 1 km of road since the heat was last cooled | Police appear ahead of you: rolling roadblocks and weaving cruisers. The cruiser behind comes up with its grappler, a yellow fork with a net ahead of its bumper: chevrons race up your lane from behind for the length of a warning, then it lunges. Change lane. If the net takes your rear wheel, the cruiser hangs on for a second, you lose speed and a life. |
| ★★★ | more of the same, or 2.4 km | A police helicopter comes and goes. It flies in from one side, holds station far ahead and high up, side-on, sweeping the road with its searchlight, makes three or more attacks, then turns away and climbs out on the other side; it is back 10 to 16 s later. For an attack it turns to face you and the light locks the lane you are in (the beam turns amber, then red, with a target on the lane); a warning later it fires down that lane from its two gun pods. |
| ★★★★ | 4.4 km | **The interceptor**: a second, faster cruiser comes up outside the rail on your side (that corner of the screen flashes), draws level and waits for its moment. Then it signals, with chevrons running from it into your lane and a warning over the lane, and swerves into you: from outside the rail into the side lane, or, if you are in the middle, straight across the side lane into it. Go the other way. **Twin searchlights**: the helicopter lights two lanes at once, yours and the one beside it that leaves you the harder way out; take the dark lane. **The cruiser that cuts you off** (see above). |
| ★★★★★ | 7 km | **The walking barrage**: the helicopter fires down all three lanes in quick succession, one at a time, 1.05 s apart. Only the lane whose turn it is is lit, the next one lights as that one is fired on, and chevrons across the road show which way it is walking. Get out of each lane before its turn and slip in behind it. **Pincers**: two units may now attack at the same time (three from threat level 14), for example the grappler from behind while the helicopter has the lane beside you. |

Heat from hits cools by one star every 12 s once 10 s pass without an incident, but never below the level the road has earned. **Up to level 15 the third nitro burst cools the heat by two stars**, and the road count for the next star carries on from there. The call-out for each burst counts them (NITRO 1/3 TO COOL THE HEAT). From level 15 on the bursts no longer cool the heat, and the call-out is gone.

**The threat level** (LV beside the stars) is the other clock. It rises by one every 20 seconds of a run and never comes down (the game has a hook for a difficulty algorithm, the timeline's `pace` event, which changes how fast it climbs from then on: × 0 to × 4, never down; nothing in the game uses it yet, it is for the test bench in `tools/sim/`):

- **You get less time.** The reaction time everything on the road allows you falls from 0.72 s at level 0 to 0.28 s (reached in a little over four minutes). Every police warning lasts that plus 0.45 s: 1.17 s at first, 0.73 s at level 20. Past level 20 it goes on falling (see below).
- **Attacks come sooner.** The pauses between attacks shrink with every level (intervals ÷ (1 + 0.1 × level), with no top), and the helicopter stays for more attacks (one more every 5 levels up to level 15, then one more every 10 levels past 20).
- **Speed.** The car accelerates for the whole run (see below), so everything arrives sooner.
- **Traffic thickens and turns on you** (next section). The rows close up by 1.5 % a level, to 20 % closer from level 14, and closer again past level 20.
- **Nitro stays, its rescue gets scarce.** A charge takes a tenth more cells with every level, but never more than one and a half times the first. From level 15 only every second burst gives a lost life back and the bursts stop cooling the heat; from level 30 it is every third burst, and from there one burst more for every 20 levels (every fourth from level 50, every fifth from 70 …).
- **The heat has a floor.** From level 4 (80 s) the wanted level never drops below two stars, from level 8 never below three, from level 14 never below four.
- **The score comes faster.** Every level adds 5 % to the multiplier (×2 at level 20, ×3 at level 40, with no top), so the harder the road, the more everything on it is worth.

**There is no top level.** Level 20 is where the climb as first designed ends (and the highest level a run can be started at). Past it the game goes on getting harder with every level, for as long as the run lasts. What can grow without end does: the police's cadence, the helicopter's attacks, the bursts a lost life takes, the road speed, the score. What has a floor a driver could not get under goes on from where it stood at level 20 towards a further limit, ever closer and never there (x / (x + 12) of the way, x levels past 20: half-way at level 32, three quarters at level 56): the reaction time from 0.28 s towards 0.1 s (warnings 0.64 s at level 32, never under 0.55 s, which is still longer than a lane change takes), the rows up to 15 % closer again, lane changes signalled and steered more suddenly, cut-ins and drifting more often, the pause after an attack shorter, more pairs, convoys and police ahead. Every attack still leaves a way through (the look-ahead bot drives level 150 to 200 untouched).

**The traffic is alive.** Nobody holds a lane or a place in it:

- **Everyone wanders.** Every car, van and taxi weaves across its own lane all the time: a fifth of a unit either way at level 0, a full unit by level 15, and faster.
- **Some swerve.** Now and then one swerves hard towards a lane line and straight back. Every two seconds each vehicle has a chance of it: 4 % at level 0, rising to 55 % by level 17, and the swerves get bigger (up to 1.2 units on top of the wander) and quicker. A swerving car can lean a quarter of its width into your lane; it can never touch you there.
- **They change lane.** Somewhere in the traffic ahead a vehicle signals and moves over: one every nine seconds or so in the first minute, one every two seconds by the fifth. The signal and the move both get shorter with the level (0.45 s and 0.85 s at first, 0.12 s and 0.5 s at the end), so lane changes become abrupt.
- **They cut in on you, on purpose.** A vehicle in the lane beside yours waits until you are nearly on it and then cuts into your lane, or, if you were about to change lane, into the lane you were going for. These are marked: big red chevrons instead of amber ones, and a horn. About 4 a minute at the start of a run and 6 to 7 a minute from the third minute on (fewer than they could be: the rows are closer, which leaves less room for them), and they leave it later and later: you get 2.6 s from the signal at first and 1.6 s by the fifth minute.
- Like a police attack, a lane change is only made if the forecast still leaves you a way through in the reaction time you are allowed. That is the only thing that holds them back.

**How the police think.** They do not attack on a timer. Twenty times a second each unit that is ready looks at a forecast of the road for the next 6.8 s, which is all the traffic there is (where every vehicle, every lane change and every attack already under way will block each lane, with a tenth of a second of slack added around all of it) and lays its attack over that. It goes ahead only if a driver in your lane, given the reaction time for the level and a slightly slow lane change, would still have a way through. Among the ways it could attack it picks the one that leaves the hardest way out. Other things they do:

- **They take turns.** The unit that has waited longest goes first; an interceptor on its way goes before the others.
- **They learn which way you dodge.** Every dodge is counted. If you favour one side, the interceptor comes up that side and the twin searchlights take that lane.
- **They have the traffic held back for set pieces.** An interceptor's swerve, twin searchlights and the barrage are asked for a few seconds ahead: the traffic leaves a gap, strung with cells, and the attack comes when the gap does.
- **They hold off near anything unsettled.** A cruiser still weaving, or one waiting to cut you off, has not picked its lane yet; an attack must be over well before you reach it.

**Scoring and speed**

- **Distance** scores points all the time.
- **Overtakes** add 1 to the combo, **close calls** (leaving a lane just before you would hit) add 3. **Dodging a police attack** scores 300 × the multiplier (DODGED). The multiplier is ×1 + 0.1 per combo step, up to ×5, plus 25 % per star above the first, plus 5 % per threat level (no top).
- **The car accelerates all the way.** It pulls steadily through six gears, from 139 MPH off the line to 269 MPH as top gear engages (after 6.4 km, about 80 s), and in top gear it keeps gaining: 550 MPH about five minutes into a run (41.5 km), and from there on, without end, about 7 MPH more every 20 seconds (some 760 MPH after fifteen minutes; the speedometer goes to four digits). You hear it: the engine note climbs through each gear and falls back at the change. There is no brake. The car has weight: when a hit slows it, it takes about two seconds to get the speed back.
- **Nitro** lasts 5.6 s: it accelerates towards twice your normal speed, holds full boost for 4 s, then eases off over 1.6 s. During a burst you smash through traffic and police cruisers (a cruiser costs half a star). Every third burst cools the wanted level by two stars. Nothing can touch you for a second after a burst ends (at top gear it peaks at about 1,100 MPH, and the car needs that long to settle). What a burst adds grows with the road speed, and past 550 MPH it is shed as much faster (`GAME.nitroShed`): a burst is over in the same time at 300 MPH and at 2,000, and the car is back at its road speed when it can be hit again.
- **The smash chain.** Every vehicle you ram in a burst is a link. A link made within 2.2 s of the last one is worth half the base more than the one before: 200 for the first, 300, 400 … up to 1,100 from the tenth on. That is multiplied by what you hit (a truck ×1.5, a taxi ×1.25, a police cruiser ×2, the pursuit car or the interceptor ×2.5) and by your multiplier. The meter at the top right shows the links, what the chain has paid and the time left to add another; each link rings a note higher than the last, and the chain is called out at 3, 5, 8, 12, 16 and 20 links (TRIPLE SMASH, RAMPAGE, WRECKING BALL, UNSTOPPABLE, JUGGERNAUT, MIDNIGHT LEGEND). When the time runs out the chain is banked. A hit breaks it.
- **A burst breaks the police off.** The pursuit car cannot follow: a grappler run it was lining up is called off (GRAPPLER OUTRUN) and it falls well back until the burst is over. An interceptor riding level with you is left behind. One that swerves into you during a burst is thrown off the road, spinning, in a shower of sparks, and is out of action for 14 s; a vehicle you hit is thrown: the blow carries it on ahead of you and off to the side, spinning, for a third of a second. Then it de-rezzes: a lattice of cyan lines comes up over the body, it breaks into small voxels in glitching bands from the road up, cyan and magenta, with thin data trails and columns of light, and they stream away behind you.
- **Slipstream**: staying close behind a vehicle before you pull out scores a bonus.

**Spare tapes.** A run starts with one spare tape and the rack holds three (the three slots at the top of the screen). More are found on the road: a dark cassette unit hanging over a lane, with two turning reels ringed in cyan light, the rewind mark between them and a red strip of light under its louvred lid (a 3D model, `js/tape.js`), over a turning seal of light on the road and with a beam above it. Drive through it to take it. The first comes 30 seconds into the run, the second 60 seconds after the first is taken, and each one after that takes 1.6 times as long as the one before (96 s, 154 s, 246 s … at most 8 minutes); the wait does not run while the rack is full. Like the energy cells it rides with the traffic and slides to a clear lane when a vehicle comes over it. A tape you drive past comes round again 20 seconds later. A tape taken in the three seconds that a rewind undoes stays taken.

**The results screen.** When the run ends the tape is ejected and the score is counted up, line by line: distance, traffic passed, close calls, nitro smashes (with the best chain), police dodged, energy and slipstream. The lines add up to the total exactly. Then the total lands, a grade is stamped on it (D below 15,000, C, B from 50,000, A from 120,000, S from 250,000, each with its name, from SUNDAY DRIVER to MIDNIGHT LEGEND), and it is set against your best score, with how far the next grade is. Six numbers sum the run up: top speed, time, best chain, police wrecked, nitro bursts fired and the wanted level reached. A tap or a click skips the count; REWIND, NEW RUN and HOME work from the start.

**Records.** Under five of the six numbers the results screen also shows the record, the best that number has been in one run in this browser (top speed, time, best chain, police wrecked, nitro fired), or ★ NEW BEST when the run has beaten it (`js/records.js`). The records only read the run's statistics: they change neither the game nor the score, and they are kept in this browser like the best score.

**The road.** One highway into the city for the whole run, drawn on the neon grid: three grid cells are the three lanes, the bright rails are its edges, reflector posts stand on them (amber on the left, white on the right). It is not straight or flat. After the opening straight it sweeps left and right in long bends and rises and falls over crests, the whole grid bending with it; the camera looks into each bend, the car leans, and the sun and the city swing across the screen and come back: the road always returns to the line that leads to them. The bends are in the picture only; the game is still three lanes. On the horizon the megastructure towers, over the road a sign gantry every 2,400 units and a big billboard every 1,600, beside it roadside signs on posts. The four colour presets only change the mood, like the time of the evening; they switch every 40 s or 5,200 road units, whichever comes first.

**Fairness.** Every row leaves a lane open within one lane of the previous opening, and rows are spaced for the speed you are really doing, with room for their stagger. The lanes run at different speeds, so each vehicle starts behind or ahead of its place by what its lane will gain or lose, and the speed difference between lanes follows how fast you are closing: a row closes up to its planned stagger when you reach it whether you come in slowed by a hit, at cruising speed or in a nitro burst (a vehicle that changes lane takes up its new lane's speed and leaves its row). A taxi or a crossing cruiser is in its new lane about half a second before you arrive; a weaving cruiser takes its lane at least 1.2 s before, and the row after it leaves the middle lane open. Warnings are timed for the speed you would be doing flat out, so being slowed on the way in never shortens one. No police attack and no lane change in the traffic happens unless the forecast of the road leaves a way through it (see *How the police think*): one that also ends in the lane the next row of traffic will count on. Traffic is laid out 6.6 s of driving ahead, so the forecast covers the whole of even the longest attack. The previously recorded fairness checks with `tools/bot.mjs`, which drives by the same forecast but is told nothing in advance, covered 120 different seeds for 5 minutes each (to threat level 15, three quarters of it at five stars), 12 for 10 minutes, and 80 for 5 minutes firing the nitro whenever it is charged, without taking a single hit. These are reference results from gameplay development, not a new test run for the documentation update. Re-run the soak when changing gameplay values. `tools/rl/soak.mjs` is the same soak with the learned controller at the knobs (the level, the easing and the road speed set as in the game, the nitro fired whenever it is charged). When the speed was first let run ahead of the level on clean streaks, it drove 120 roads that way, 60 of them for 20 minutes (to 1,950 MPH; 2,480 from a level-20 start), and was hit twice in 25 hours of driving; with the speed kept to the level, once in 17 hours on 96 roads; in the plain game from level 1, once in 5 hours on 60 roads. Where those hits were looked into a way through was there: the bot's forecast is more cautious than the game's collisions, and it gives up a lane it could have kept. (That soak is also what showed that far past 1,000 MPH a nitro burst was not over when its protection ended, the car still 5 % too fast at 1,350 MPH and 20 % at 1,800, which cost the bot a hit about every twelve minutes past 1,400 MPH: what a burst adds is now shed in proportion, see *Nitro* above, and the numbers here are from after that.)

**How it sounds and hits.** Every sound is synthesised, no samples beyond the drum kit:

- **Hits.** Ramming a vehicle in a nitro burst is a heavy crunch: a body thump, a crack, sheet metal ringing at its own inharmonic pitches, glass, debris rattling down, heard on the side it happened. Ploughing through one or crashing is the same, bigger. A sideswipe, the grappler's net and an interceptor slamming in grind metal on metal with sparks in it. Big hits duck the music for a moment.
- **The guns.** The helicopter's strike is a burst of rounds down the lane, 22 a second, each a crack and a thud, with the odd ricochet whining off the road, panned to where it lands.
- **The car.** The engine climbs through each gear and falls back at the change, with the hiss and clunk of the shift; at speed a turbo whine comes in. A nitro burst roars like a jet. Attack warnings are silent and carry no text: the picture carries them.
- **The wind.** Road wind runs under the engine, louder and brighter the faster you go; a rush of air sweeps across at the launch of a run, when the nitro fires and on a close call. (A car passing in the next lane still plays nothing.)
- **Energy.** Each cell plays a soft pickup sound: the same sound every time, not a note in a scale. The game uses the felt one, a low, round thump like a felt mallet on wood; the other four designs can be tried with `?cell=a`, `b`, `d` or `e` (droplet, glass, breath, glow), and `?cell=off` plays none.
- **The music follows the chase.** From three stars a low pulse runs under it, from four toms drive into every fourth bar, at five a brass hit lands on every other downbeat and a high alarm motif plays. On the last life the music goes muffled and a heartbeat thumps on the beat.

And it hits on screen:

- **Hit-stop.** The picture holds for a few frames on every impact and then catches up: a smash 55 ms (95 ms on a chain milestone or an interceptor thrown off), a hit that costs a life 140 ms, a crash 240 ms.
- **The camera** kicks towards the side a hit came from, the lens punches in on a smash and out on a hit, gunfire close by rattles it, and the faster you go the wider it opens. Every hit also shakes the whole camera, the lens, its position and its roll, with a force that goes with the square of how hard the hit was: a scrape rattles, a smash thumps, a crash throws the picture about (up to a tenth of the screen's height). The HUD jumps with it, and a phone that can vibrate does. With reduced motion the shake is a third as strong and the flashes are capped.
- **Light.** Particles are neon, not fire: sparks are cyan with white-hot ones among them. Smashes throw sparks and light the grid under them with a ring running out from the wreck; a sideswipe sprays sparks along your flank; a nitro burst sends a shockwave over the grid; flashes are tinted by what they were (amber smash, red police hit, white-hot crash, magenta level-up). Streaks of light rush past at the roadside at speed.
- **The last life** is a state you can see: the edges of the picture glow red in time with the heartbeat and the car trails smoke and sheds sparks until a nitro burst gives the life back.
- A crash is the biggest of all: a white-hot core, 70 sparks and 44 shards of the car, a ring 30 units out over the grid, the lens slamming back, the picture shaking for most of a second.
- All of this stays on at full force with reduced motion too (only the intro is calmer there).

**Pause.** `P` pauses the run like a VCR: the game clock stops and the music carries on, muffled. The run also pauses by itself when the tab is hidden or the window loses focus, and stays paused until you resume.

Each visit gets its own traffic. `?seed=7` pins it, and `?free=1` is the plain cruise with no traffic and no police.

## Inspection and determinism

Every frame is a pure function of scene time, the seed, the viewport and the event timeline. That includes the game: traffic, collisions, score and the rewind are simulated at 240 Hz from the event log. Two layers make use of this.

**URL parameters**

| Parameter | What it does |
|---|---|
| `?t=7.0&script=canonical` | Freeze on scene time 7.0 s of the canonical interaction script (START at 1.0 s, so this is opening time 6.0; the title lands at `?t=21.0`) |
| `?script=canonical` | Replay the canonical sequence live: the intro, a recorded clean drive with the nitro charged by the energy and fired twice, the four presets, a music pause, then the home screen and a second start, which opens with the intro again |
| `?seed=7` | Pin the traffic seed (each visit otherwise gets a random one, stored in its start event) |
| `?free=1` | Free cruise: no traffic, no police and no game over; a nitro charge comes back 7 s after you use one |
| `?dda=0` / `?dda=1` / `?dda=2` | Difficulty: the fixed climb / the rule-based controller / the learned controller (the default, except in a free cruise) |
| `?speed=1` / `?speed=0` | How the learned controller sets the road speed: with the level and no more / not at all, the speed only follows the distance driven (the default is `2`: with the level, and ahead of it on a clean streak) |
| `?events=[…]` | Replay any JSON event list. Export one from the console with `MC.events()` |
| `?hud=1` | Debug HUD: time, phase, fps, quality tier, audio state |
| `?frame.carKWide=5.2&frame.shiftWide=0` | Override a framing constant (`FRAME` in `js/director.js`) for tuning |
| `?tier=0..6` | Pin a quality tier. Without it, tiers adapt to the measured frame time: desktops use 0–4, phones and tablets start at 3 and can go down to 6 |
| `?cell=a` … `?cell=e`, `?cell=off` | The energy pickup sound: one of the five designs, or none |
| `?lite=1` / `?lite=0` | Force the phone render path on or off (it is on by default only on phones and tablets; see below) |
| `?w=1920&h=1080&capture=1` | Fixed-size render target for stills |

**Console API**

- `MC.seek(T)` and `MC.play()` freeze on and resume from a scene time.
- `MC.state(T)` returns the full frame description.
- `MC.events()` returns the recorded live timeline.

## Skill observer and AI monitor (development only)

`js/skill.js` watches every run and estimates the driver's skill (six parts: hazard handling, route planning, reaction, stability, nitro, learning), the pressure they are under and the level that would suit them. It only reads the timeline and never changes the game. `?ai=1` or the `` ` `` key shows the AI monitor panel; in the console, `MC.skill()` gives the estimate and `MC.skillSummary()` the run's counts. It reads what the driver goes after on purpose as play, not as slips: weaving to take energy cells or to shave past traffic, and steering into vehicles during a nitro burst. The panel shows that style (cells and close calls a minute, vehicles smashed per burst), and smashes per burst count towards the nitro part. `copy(JSON.stringify(MC.events()))` in the console copies a session's inputs, which replay exactly in Node for calibration.

## Dynamic difficulty

The game adjusts its difficulty to the driver. By default the learned controller below is at the knobs; `?dda=0` turns it off (the fixed climb: one level every 20 s), `?dda=1` puts the rule-based controller of this section there instead. A free cruise stays the fixed climb unless the address asks.

The rule-based controller, `js/dda.js`, reads the skill observer every 5 s and writes two timeline events, so a run still replays exactly:

- `pace` — how fast the level climbs (×0 … ×4 of one level per 20 s). Strong drivers climb faster, weak ones slower. (The event also takes a pace under 0, down to ×−4, which brings the level back down, to 0 at the lowest; these rules never use it, the learned controller below does.)
- `ease` — 0 … 1, how far the road is relaxed (`EASE` in `js/game.js`). It has four parts: *see* (more time to see things coming and more warning before each police attack), *room* (wider gaps between traffic rows, longer between cut-ins), *police* (longer between attacks, a longer rest after a hit, slower heat) and *supply* (a nitro charge that takes fewer cells, a tenth of them on the last life with no charge in hand (`GAME.nitroRescue`), and the next spare tape up to twice as soon). One number sets all four, which is what these rules do; a list of four sets each on its own, and the supply alone also goes down to −1, where the next spare tape takes up to twice as long (the nitro is never made scarcer). At 0 the game is unchanged. A warning already on screen is never shortened.

Rules of the controller: the first 30 s of a player's very first run and the first 15 s of later runs are left alone; a hit counts for about 40 s and a string of them brakes the climb and eases the road at once; pressure comes back slowly, one step at a time, so the difficulty does not see-saw; a rewind does not count a mistake twice. The AI monitor shows what it is doing (`MC.dda.state()`, `MC.dda.log()`), and the run statistics carry `dda_ver` and the list of changes. `node tools/sim/bench.mjs --algos fixed,dda` compares it with the fixed game over the simulated players.

### The learned controller (the default; also `?dda=2`)

A small neural network sits at the knobs instead of the rules (`js/dda-rl.js`, the network's numbers in `js/dda-policy.js`). It has five of them: the pace, and the four parts of the easing each on its own. The rules above still run alongside without touching the game: for each knob the network either does what the rules would do, or heads for a setting of its own (a pace of ×−3, ×0, ×1, ×2 or ×4; 0, 0.5 or 1 for see, room and police; −1, 0 or 1 for the supply) when it expects that to turn out better than the rules' by a margin (`POLICY.prior`); the same margin then holds a knob to the choice it is on, so that it does not go back and forth over a small difference. Among what the network sees is which way each knob last moved and how lately. So it can bring the level back down for a driver it has run away from, ease only what a driver is failing at, and make the spare tapes rarer for a driver nothing can touch. It moves its own settings one step at a time, leaves the first 10 s of a run alone (30 s of a player's very first run), and stops hurrying once the level is where the game stops getting harder. The network does not learn while the game is played: one version behaves the same for everyone, and `MC.dda.policy` names it.

**A run starts part-way up, higher for a driver known to be good.** With the learned controller a run starts at level 1 (`RL.START`) at least, and up to level 10 for a driver the runs before showed to be good: a level for every 3.3 points of the observer's rating over 55 (`RL.KEEP`, `keepLv` in `js/dda-rl.js`; only a run of 45 s with a rating the observer is sure of counts, and each run moves what is remembered half of the way). The browser remembers it (`mc-dda-start` in local storage; it is never sent). Not so if the player chose a starting level in the settings or has never finished a run: from there the level is hurried up for a good driver and brought back down for one it is too much for. (From level 1 a simulated weak driver's run is over within the first minute about as often as in the plain game, one run in eight to ten, though the first knock-out comes sooner; from level 2 it is one run in five. A good driver is on the fastest climb within seconds either way.)

Whatever the network asks for, the controller keeps to a few rails (`rails()` in `js/dda-rl.js`): nothing is made harder within 15 s of a hit or on the last life; the easing is taken away a step every 15 s at the fastest (it also holds the wanted stars back, so letting go of it at once brings them in a rush); the pace rises half a step at a time and stays down for 15 s once it has come down; and a pace of the network's own never takes the level past the fastest climb of the design (level 7 at one minute, 13 at two, 18 at three, 20 at five; a run that starts part-way up joins that climb where its level lies on it). Easing off, slowing down and bringing the level down are never held back, and where the game is only following the rules nothing changes. A level that changes quickly, up or down, does not spoil the forecast the fairness checks rest on: from the first `pace` event the traffic's wander keeps its own clock (`swX` in `js/game.js`), so it turns at the rate of the level of the moment.

**The road speed is set with the level, and runs ahead of it on a clean streak.** The controller gives the car's speed the pace it gives the level (the `speed` timeline event, `setSpeed` in `js/game.js`: at 1 the car goes up its speed curve as fast as it drives, as in the plain game, at 2 twice as fast, at 0 the speed holds; the speed itself never jumps). So a driver hurried up the levels is doing about the speed the plain game has at each level, instead of a speed that only follows the distance driven, and where the level is held or brought back down the speed holds: it is not brought down with the level. On a clean streak it runs ahead (`RL.LEAD`, `speedPace()` in `js/dda-rl.js`): from 20 s without a hit the speed's pace is raised by a half at every decision (5 s), by 2 at the most, though not on the last life and not while the level is held or coming down. A hit ends the streak, and for the 15 s after it the speed's pace is lowered by 3 until what the streaks had added is given back: never more than that, so the car is never slower than the level alone would have left it. The cleaner the driving, the faster the car: a simulated expert ends a five-minute run at about 840 MPH instead of 650, a beginner at the speed it had before. `?speed=1` leaves the clean streak out and `?speed=0` leaves the speed to the distance driven; the simulated drivers plan in seconds and do not feel speed, so the training mark is the same in all three: which of them the game is played with is a matter of feel. `MC.dda.state()` gives the speed's pace and what the streaks have added so far (`lead`, in seconds of the usual pace: 20 are a level's worth).

It was trained against the simulated players of `tools/sim/` (`tools/rl/`): at many decisions the run is copied, each copy tries one other setting of one knob for 40 s and plays on for some minutes, and the network is fitted to what the copies found (`REWARD` in `tools/rl/run.mjs` says what counts as doing well: hits coming at a "just right" rate, or, for a driver who is not being hit, the top level on an uneased road with the tapes made rare; in the first minute the level is held against the fastest climb the rails allow, not against the top level; a run that ends weighs heavily). Training runs start at mixed levels.

```bash
node tools/rl/test.mjs                              # the training ground drives exactly like the bench; the game and the trainer pick alike; the rails hold
node tools/rl/soak.mjs                              # fairness soak: the look-ahead bot drives with the learned controller at the knobs (--speed 0|1|2, --secs, --n, --lv)
node tools/rl/train.mjs --minutes 180               # train (all cores; writes tools/rl/out/, not committed); --resume carries on
node tools/rl/train.mjs --sweep --sweep-seeds 240   # the best network against the rules on other roads, at several margins
node tools/rl/train.mjs --starts 0,2,3,4,5          # … and from each of these starting levels: where should a run start?
node tools/rl/export.mjs                            # tools/rl/out/best.json → js/dda-policy.js
node tools/sim/bench.mjs --algos fixed,dda,rl       # the fixed game, the rules and the network over the simulated players
```

## Tools (development only)

These scripts are for checking a working copy before pushing. The browser tests drive a copy served by `python3 tools/serve.py`.

```bash
cd tools && npm install          # playwright-core, used with your installed Google Chrome
```

```bash
node tools/render-audio.mjs      # offline reference renders (48 kHz/24-bit) + EBU R128 / true-peak via ffmpeg
```

```bash
node tools/capture.mjs renders/keyframes 1920x1080 7.0,11.5   # deterministic stills
```

```bash
node tools/interact.mjs          # end-to-end input test in free mode (mouse, keyboard, focus loss, settings panel, start/skip …)
```

```bash
node tools/game-test.mjs         # game simulation unit tests: determinism, crash, home / restart, rewind, sideswipe, busted, grappler, helicopter, interceptor, barrage, planned attacks, steering curves, rolling roadblock, weaving cruiser, nitro stock, stars, threat level, pause
```

```bash
node tools/game-ui.mjs           # browser test of the game flow: run opening, no brake, results screen, rewind, home, pause menu, busted, nitro stock, energy counter, smash chain, phone layouts
```

```bash
node tools/skill-test.mjs 8 300  # the skill observer (js/skill.js) on the simulated drivers: does its rating rise with skill? (add --log for one run's notes)
```

```bash
node tools/bot.mjs               # fairness soak: a look-ahead bot drives several seeds (add --nitro, --secs 300, --seeds 16)
```

```bash
node tools/scenes.mjs renders/scenes 1280x720   # stills of the moments worth checking: grappler run, searchlight lock, roadblock, rewind, menus …
node tools/scenes.mjs renders/scenes 1280x720 1000 heli   # only the shots whose name starts with "heli"
node tools/seq.mjs renders/scenes/seq 42.1 43.6 6   # a strip of frames from a bot run, to judge motion (a lane change, a weave, a pass)
node tools/vary.mjs '{"rowGap":[1.2,0.75]}' 40 300   # the fairness soak with some constants overridden: how hard can it get before the bot takes hits?
node tools/smoke.mjs             # after a build: the Pages build and both single files load a five-star moment without errors
```

Open `http://localhost:8086/tools/vehicle-preview.html` to see the traffic and police bodies on a studio floor (`&rows=0,3` picks vehicles, `&views=6,2,1` the angles, `&paint=1` another colour, `&t=0.4` turns the wheels), `http://localhost:8086/tools/heli-preview.html` for the helicopter from eight sides, and `http://localhost:8086/tools/tape-preview.html` for the spare tape.

```bash
node tools/touch.mjs             # emulated-touch test at 390×844
```

```bash
node tools/juice.mjs renders/juice 1280x720 chain,fling,outrun,crash,results   # frames around staged moments: a smash chain, an interceptor thrown off, a crash, the results screen
```

```bash
node tools/human.mjs '{}' 16 900   # how long a run lasts for drivers with human limits (reaction lag, lapses): novice, average, skilled, expert
```

```bash
node tools/sim/bench.mjs [--full]   # test bench: 11 simulated player styles × difficulty algorithms on the same seeds, in parallel; writes a report to tools/sim/results/ (not committed)
```

```bash
node tools/sfx-check.mjs         # levels of the game's sound effects against the music
```

```bash
node tools/cell-sounds.mjs       # renders the five energy pickup sounds, alone and in the game's mix, as WAV files
```

```bash
node tools/perf.mjs              # GPU-synchronised frame cost at several sizes and tiers
```

```bash
node tools/perf-mobile.mjs 4 "&tier=3"   # phone viewport, CPU throttled ×4: frame cost and the CPU split per scene
```

```bash
node tools/adapt-test.mjs        # a slow phone steps down to the lowest lite tier and stays; a desktop never enters the lite tiers
```

```bash
node tools/frame-hash.mjs > a.txt   # hashes of 13 canonical frames: run on two working copies and diff to prove the picture is unchanged
```

```bash
node tools/audio-smoke.mjs webkit https://leozhang8654.github.io/midnight-cruise/   # audio start-up check in chromium | webkit | firefox
```

```bash
node tools/mobile-smoke.mjs      # iPhone 13 emulation on WebKit: render, tap START, audio, touch layout
```

```bash
node tools/export-video.mjs      # deterministic 1920×1080 60 fps MP4 of the ignition with its audio → renders/video/
```

```bash
node tools/build.mjs             # after any code change: regenerate js/audio/worklet.bundle.js, docs/ (the Pages site) and dist/
```

```bash
python3 tools/fetch_samples.py && python3 tools/prepare_samples.py   # re-download and re-prepare the CC0 samples
```

```bash
python3 tools/spectrum.py renders/audio/cruise_ref.wav ; python3 tools/onsets.py renders/audio/ignition.wav
```

The tools need Node 18+, Google Chrome, Python 3 with numpy, and ffmpeg (for the loudness measurement). For the WebKit and Firefox checks, also run `npx playwright install webkit firefox` from `tools/`.

## Files

```
index.html            semantic shell, controls, cassette deck, VCR OSD
css/style.css         UI styling (no CSS transitions drive animation)
js/cue.js             THE cue sheet: timecodes, harmony, patterns — read by picture and sound
js/timeline.js        event log + 240 Hz fixed-step simulation (speed, lanes, runs, home / restart, rewind)
js/game.js            the game simulation: traffic generator, pickups, collisions, score, stars and threat level, and the police: the pursuit car and its grappler, the interceptor, the helicopter's three attacks, the cruiser that cuts you off
js/foresight.js       the forecast the police plan on and the bot drives by: where each lane will be blocked over the next seconds, and whether a driver can still get through
js/road.js            the shape of the highway (bends and rises), as JS for the camera and the car and as GLSL for every vertex of the world
js/gameview.js        game layer and highway scenery: traffic, police, grappler, roadblock, helicopter, pickups, debris, city, gantries, billboards
js/vehicles.js        the eight traffic and police vehicles after the vehicle studies: lofted hulls with cut wheel arches, chamfered blocks, tube frames, turned wheels that spin, lettering; metallic paint, glass, trim and lamp materials; one instanced mesh each
js/heli.js            the police helicopter: one lofted body (bubble, cabin, boom) with T-tail, skids, searchlight, gun pods and blurred rotor discs
js/tape.js            the spare tape on the road: a cassette unit with a louvred lid, turning reels, the rewind mark and light strips
js/director.js        pure choreography: (T, events, viewport) → frame description
js/world.js           sky/sun, grid, wireframe mountains, palms, light trails (GLSL)
js/title.js           extruded chamfered logotype + chrome material, 1986 plate
js/neon.js            “Cruise” as an SVG path → luminous tube ribbon
js/post.js            MSAA half-float pipeline, bloom pyramid, VHS finishing pass
js/cinema.js          the opening film: six shots, each a pure function of time (lens, cars, lights)
js/ui.js              inputs → timeline events, deterministic window physics, OSD
js/records.js         the personal records on the results screen (read the run's statistics, kept in this browser)
js/audio/synth.js     the synthesizer, sequencer, FX and mastering chain (pure JS DSP)
js/audio/samples.js   the CC0 sample manifest
js/audio/worklet.js   AudioWorklet host (worklet.bundle.js = generated, import-free build of it)
js/audio/engine.js    main-thread audio: worklet loading, sample decoding, clock mapping, volume/mute
assets/samples/       the 9 CC0 one-shots (48 kHz WAV); assets/src/ = untouched Freesound downloads + sources.json
docs/                 the GitHub Pages site: the single-file build as index.html + version.json (generated by tools/build.mjs)
dist/                 generated, not committed: standalone build + claude.ai artifact variant
vendor/               three.js r169 (MIT)
fonts/                Chakra Petch, VT323 (SIL OFL 1.1) + licences
renders/              output of the capture and audio tools (generated, not committed)
press/                the README images and the link-preview banner
tools/                server, capture, tests, audio render + measurement
```

See **CREDITS.md** for licences.
