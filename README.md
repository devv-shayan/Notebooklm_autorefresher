# NotebookLM Web Source Refresher

A Chrome extension prototype that adds a manual **"Refresh web sources"** workflow inside NotebookLM.

NotebookLM currently snapshots web URLs when they are added. This extension provides an in-page button that attempts to:

1. Detect URL-based sources in the notebook UI.
2. Remove the existing source cards.
3. Re-add the same URLs through the NotebookLM "Add source" dialog.

## What this solves

- Gives you a single manual action to refresh multiple web URL sources.
- Avoids repetitive click-through for each source.

## Limitations

- This is UI automation (there is no official NotebookLM refresh API for web sources).
- If NotebookLM changes labels/DOM structure, selectors may need updates.
- Some sources may fail to re-add automatically depending on notebook state or modal timing.

## Install locally

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select this repository folder.
5. Open NotebookLM and look for the floating **Web Source Refresher** panel in the lower-right corner.

## Usage

- Open a notebook in NotebookLM.
- Click **Refresh web sources**.
- Watch the log for progress and any URLs that must be re-added manually.
- If a refresh is interrupted, click **Restore last detected URLs** to re-add the most recent URL snapshot without removing any existing sources.
- If automatic URL detection fails, the extension prompts for manual URL paste (one URL per line) and can restore from that snapshot.
