# Term

Term is a planner and study app for students: classes, assignments and exams, shared classes and projects, a study timer, flashcards, and the Study Buddy game that pays coins for studying.

## Study Buddy

**Buddy ledger**:
The list of every coin a person has earned or spent. Their balance is its sum.
_Avoid_: coin table, wallet

**Source key**:
The name a ledger row is filed under. It says what the row paid for, such as a session, a finish, a streak day or a purchase. One source key pays once, though some sources may be raised later.
_Avoid_: source string, ledger key

**Payment**:
A ledger row written for something the person earned but hasn't been paid for yet.
_Avoid_: award row, earn row

**Gameplay**:
The person's switch for the Study Buddy. While it is off, nothing earns coins.

## Study timer

**Run**:
One study timer session in progress: its flow of study and break steps, its clock, and what it is logged against.
_Avoid_: timer, session (a session is what a finished run logs)

**Kept run**:
The copy of the current run that the device stores, shared by every tab. It is the truth for the run. A tab's own copy is only a view of it.
_Avoid_: stored run, run record, meta run

## Sync

**Record kind**:
A kind of synced row, such as items, courses, marks, decks or card reviews. Each kind has its place on the device, whether a space shares it, its place in the upload order, and whether uploading it can earn coins.
_Avoid_: table, store (when the kind is meant)

## Spaces

**Space**:
A class or a project that several people share.

**Role**:
A member's standing in a space: owner, editor or member.

**Live member**:
Someone who is in a space now, in a space that hasn't been deleted.

## AI

**AI allowance**:
The AI uses a person has left in their 24-hour window, plus the app-wide neuron ceiling that every AI call spends against.
_Avoid_: quota, caps (caps are the admin's settings for it)

**Give-back**:
Returning a use to a person's allowance because the model failed them, at most a few times a day.

**Neuron ceiling**:
The app's daily limit on Workers AI neurons, shared by every AI call.
