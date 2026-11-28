// Up/Down in the message box brings back earlier messages, like a shell's
// history. Pure logic: the popup feeds it the text and applies the result.

/** Messages you sent, newest first, each once, across all chats. */
export function recentPrompts(chats, limit = 100) {
    const seen = new Set();
    const prompts = [];
    for (const chat of [...chats].sort((a, b) => b.updated - a.updated)) {
        for (const item of [...chat.items].reverse()) {
            const text = item.kind === 'user' ? item.text?.trim() : '';
            if (!text || seen.has(text))
                continue;
            seen.add(text);
            prompts.push(text);
            if (prompts.length >= limit)
                return prompts;
        }
    }
    return prompts;
}

export class PromptRecall {
    constructor() {
        this.reset();
    }

    /** Forget the position: the user typed or sent something. */
    reset() {
        this._index = -1;
        this._draft = '';
    }

    /**
     * Moves through `prompts` (newest first): `direction` -1 is older, +1 is
     * newer. `current` is the box's text, kept as the draft to come back to.
     * Returns the text to show, or null when there is nowhere to go.
     */
    step(direction, current, prompts) {
        if (direction < 0) {
            if (this._index + 1 >= prompts.length)
                return null;
            if (this._index === -1)
                this._draft = current;
            this._index++;
            return prompts[this._index];
        }
        if (this._index === -1)
            return null;
        this._index--;
        return this._index === -1 ? this._draft : prompts[this._index];
    }
}
