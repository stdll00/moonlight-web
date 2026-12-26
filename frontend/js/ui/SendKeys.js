// A click sends a complete chord. Selecting modifiers alone has no remote effect.
const modifiers = [
    ['Ctrl', 'ControlLeft', 'ctrlKey'],
    ['Alt', 'AltLeft', 'altKey'],
    ['Shift', 'ShiftLeft', 'shiftKey'],
];
const keys = [
    ['Esc', 'Escape'],
    ...Array.from({ length: 12 }, (_, i) => ['F' + (i + 1), 'F' + (i + 1)]),
    ['Win', 'MetaLeft'],
];

/** @param {(code:string, modifiers:object, down:boolean) => void} send
 *  @param {() => void} close */
export function sendKeysGrid(send, close) {
    const grid = document.createElement('div');
    grid.className = 'send-keys-grid';
    const selected = new Set();
    function button(label, action) {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'btn btn-secondary';
        el.textContent = label;
        el.addEventListener('click', action);
        grid.appendChild(el);
        return el;
    }
    for (const [label, code] of modifiers) {
        const toggle = button(label, () => {
            if (selected.has(code)) selected.delete(code);
            else selected.add(code);
            toggle.setAttribute('aria-pressed', String(selected.has(code)));
        });
        toggle.setAttribute('aria-pressed', 'false');
    }
    for (const [label, code] of keys) {
        const key = button(label, () => {
            const active = modifiers.filter(([, mod]) => selected.has(mod));
            const flags = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };
            for (const [, mod, flag] of active) {
                flags[flag] = true;
                send(mod, { ...flags }, true);
            }
            // Win is a complete tap, bypassing the physical Mac Cmd shortcut policy.
            send(code, { ...flags, metaKey: code === 'MetaLeft' }, true);
            send(code, { ...flags }, false);
            for (const [, mod, flag] of active.reverse()) {
                flags[flag] = false;
                send(mod, { ...flags }, false);
            }
            close();
        });
        if (code === 'MetaLeft') key.classList.add('send-win-key');
    }
    return grid;
}
