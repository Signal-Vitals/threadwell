# Design

The app is a ledger: a dense, quiet table that people read down and edit in place. It should feel like a good spreadsheet that knows what a deal is.

## Rules

- **Black, white and one grey.** Hierarchy comes from weight, thin lines and the grey band of a group row. Corners are square and nothing casts a shadow.
- **Yellow means "you are here", and nothing else.** It marks the cell being edited or focused, the row under a finger on a phone, and the chosen line in the find box.
- **Black fills mean one of three things:** the page you are on, the main action, or the totals bar.
- **Late is bold with a thick underline,** and says how late in words. Errors are framed in black and say what to do. Neither relies on colour.
- **Numbers** sit on the right, so sizes compare at a glance. Text sits on the left.
- **Type:** Schibsted Grotesk, shipped with the app.
- **Words:** a button says what it does. An empty screen says what to do next.

## The ledger

Open deals, grouped by stage, by closing month or by owner. Each group row carries its count and totals, and the black bar holds the totals for everything shown.

- **Chance** is the stage's chance of winning. **Likely** is the amount times that chance.
- **Next step** shows the deal's Next step field, or its earliest open task if the field is empty. If that task is late, the cell says so.
- **Last contact** is the latest logged call, email or meeting. Notes do not count.
- A click on a cell edits it. Enter or leaving the cell saves, Escape cancels, and arrow keys move between cells. Changing Chance changes the stage. Company, contact, Likely and Last contact come from elsewhere, so they are not edited here.
- It loads up to 1,000 open deals, and says so when there are more.

Contacts, companies and the full list of deals use the same cells without the grouping.

## Screen sizes

| | Navigation | Tables | Deal board | Record |
| --- | --- | --- | --- | --- |
| Phone, under 700px | Tabs along the bottom, find and account on top | Two lines per record. A tap opens it | One stage at a time: swipe, or tap a stage name | Activity, Details and Linked as tabs |
| Tablet, 700 to 1099px | Top bar, find as an icon | Fewer columns, 48px rows | Columns that scroll sideways | Two columns |
| Laptop, 1100 to 1399px | Top bar | 35px rows, all columns from 1200px | All default stages in view | Three columns when there is room |
| Desktop, 1400px and up | Top bar | 41px rows, all columns | All default stages in view | Three columns |

On touch screens, controls are at least 44px tall and text boxes use 16px type, which stops iPhones zooming in. Dragging deals is an extra: the stage menu on each card does the same job by touch or keyboard.
