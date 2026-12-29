// The full emoji picker. Its list loads the first time it is opened.
const RECENT = 'streama.emoji';
const TONE = 'streama.tone';
const TONES = ['✋', '✋🏻', '✋🏼', '✋🏽', '✋🏾', '✋🏿'];

const make = (tag, props = {}, ...kids) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
};

// A skin tone goes right after the first character, in place of its style mark.
function toned(emoji, tone) {
  if (!tone) return emoji;
  const [first, ...rest] = emoji.replace(/^(.)\uFE0F/u, '$1');
  return first + String.fromCodePoint(0x1f3fa + tone) + rest.join('');
}

export class Emoji {
  constructor(root, pick) {
    this.root = root;
    this.pick = pick;
    root.addEventListener('click', ({ target }) => {
      const button = target.closest('.emoji-grid button');
      if (!button) return;
      const emoji = button.textContent;
      this.recent = [emoji, ...this.recent.filter((e) => e !== emoji)].slice(0, 24);
      localStorage.setItem(RECENT, JSON.stringify(this.recent));
      this.pick(emoji);
    });
  }

  async open() {
    try {
      this.recent ??= JSON.parse(localStorage.getItem(RECENT)) ?? [];
    } catch { this.recent = []; }
    this.tone = Number(localStorage.getItem(TONE)) || 0;
    if (!this.groups) {
      this.root.textContent = 'Loading…';
      try {
        const res = await fetch('/emoji.json');
        if (!res.ok) throw new Error(String(res.status));
        this.groups = await res.json();
      } catch {
        this.root.textContent = 'The emojis didn’t load. Close this and try again.';
        return;
      }
      this.build();
    }
    this.fill();
    this.body.scrollTop = 0;
  }

  build() {
    this.body = make('div', { className: 'emoji-body' });
    this.search = make('input', { type: 'search', placeholder: 'Search emojis', autocomplete: 'off', enterKeyHint: 'search' });
    this.search.setAttribute('aria-label', 'Search emojis');
    this.search.addEventListener('input', () => { this.fill(); this.body.scrollTop = 0; });
    this.hand = make('button', { type: 'button' });
    this.hand.setAttribute('aria-label', 'Change skin tone');
    this.hand.addEventListener('click', () => {
      this.tone = (this.tone + 1) % TONES.length;
      localStorage.setItem(TONE, this.tone);
      const at = this.body.scrollTop;
      this.fill();
      this.body.scrollTop = at;
    });
    const tabs = make('div', { className: 'emoji-tabs' }, ...this.groups.map(({ name, list }, i) => {
      const tab = make('button', { type: 'button', textContent: list[0][0] });
      tab.setAttribute('aria-label', name);
      tab.addEventListener('click', () => {
        if (this.search.value) { this.search.value = ''; this.fill(); }
        this.body.querySelector(`[data-group="${i}"]`).scrollIntoView();
      });
      return tab;
    }));
    this.root.replaceChildren(make('div', { className: 'emoji-top' }, this.search, this.hand), tabs, this.body);
  }

  fill() {
    this.hand.textContent = TONES[this.tone];
    const words = this.search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const grid = (name, list, group) => {
      const section = make('section', {}, make('h3', { textContent: name }), make('div', { className: 'emoji-grid' },
        ...list.map(([emoji, label]) => {
          const button = make('button', { type: 'button', textContent: emoji });
          if (label) button.setAttribute('aria-label', label);
          return button;
        })));
      if (group !== undefined) section.dataset.group = group;
      // Lets the browser skip drawing what is out of sight.
      section.style.containIntrinsicSize = `auto ${Math.ceil(list.length / 7) * 2.6 + 2}rem`;
      return section;
    };
    const show = ([emoji, label, tones]) => [tones ? toned(emoji, this.tone) : emoji, label];
    if (words.length) {
      const found = this.groups.flatMap((g) => g.list)
        .filter(([, label]) => words.every((w) => ` ${label}`.includes(` ${w}`))).slice(0, 80);
      this.body.replaceChildren(found.length ? grid('Results', found.map(show)) : make('p', { textContent: 'No emoji found.' }));
      return;
    }
    const recent = this.recent.length ? [grid('Recent', this.recent.map((e) => [e]))] : [];
    this.body.replaceChildren(...recent, ...this.groups.map((g, i) => grid(g.name, g.list.map(show), i)));
  }
}
