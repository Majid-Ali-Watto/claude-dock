// What a blank chat shows: a short welcome for its kind of chat, with prompts to start from
// (a starter only fills the message box; the user decides whether to send it).

/**
 * The welcome for `chat`: {title, text, tip?, starters?}. `asks`: the permission mode asks before
 * changes; `isRepo`: the chat's folder is a git repository.
 */
export function welcomeFor(chat, {asks = false, isRepo = false} = {}) {
    if (chat.review) {
        return {title: 'Review changes',
            text: 'Choose the Source (the branch with the changes) and the Target (the branch they go into) ' +
                'above, then press Review. With a pull request open for them, Claude comments on it; without ' +
                'one, it lists the problems here and you can have them fixed. Or ask about anything in the repository.'};
    }
    if (chat.noFolder) {
        return {title: 'Just chat',
            text: 'A plain conversation for learning or thinking something through. Claude can\'t read your ' +
                'files or run anything here, so it answers quickly.',
            starters: [
                {label: 'Explain something simply', prompt: 'Explain this to me simply: '},
                {label: 'Help me write a message', prompt: 'Help me write a message about '},
                {label: 'Brainstorm ideas', prompt: 'Help me brainstorm ideas for '},
            ]};
    }
    return {
        title: 'What can I help with?',
        text: 'Ask a question or give Claude a task in this folder. It can read your files and run commands' +
            `${asks ? ', and it asks you before it changes anything.' : '.'}`,
        tip: 'Type / for commands and @ to mention a file. Your chats also appear in Claude Code, ' +
            'in VS Code and the terminal.',
        // Git starters only in a repository; three chips is what fits in a row.
        starters: [
            {label: 'Explain this project', prompt: 'Explain what this project does and how it is organised.'},
            ...isRepo ? [
                {label: 'Commit message', prompt: 'Write a commit message for my uncommitted changes (the ' +
                    'staged ones if any are staged). Only write it; do not commit.'},
                {label: 'Recent changes', prompt: 'Summarise my recent git changes in plain language.'},
            ] : [
                {label: 'Find improvements', prompt: 'Look through this project and suggest the three most worthwhile improvements.'},
                {label: 'Write a script', prompt: 'Write a small script in this folder that '},
            ],
        ],
    };
}
