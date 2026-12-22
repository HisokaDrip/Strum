// Small line icons. They only ever sit next to words or on a button that has a spoken name.
import { html } from '../vendor/ui.js';
const D = {
  plus: 'M12 5v14M5 12h14', search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM16.2 16.2 20 20', clip: 'm19 11.5-7.4 7.4a4.6 4.6 0 0 1-6.5-6.5l7.8-7.8a3.1 3.1 0 0 1 4.4 4.4l-7.7 7.7a1.5 1.5 0 0 1-2.2-2.2l7-7',
  mic: 'M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3ZM6 11.5a6 6 0 0 0 12 0M12 17.5V21', send: 'M12 19V5M6 11l6-6 6 6', menu: 'M4 7h16M4 12h16M4 17h16', close: 'M6 6l12 12M18 6 6 18',
  models: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM9 19.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5Z', library: 'M5 4v16M10 4v16M14.500 4.600 19 19.500', stop: 'M7 7h10v10H7z', play: 'M8 5.500v13l10.500-6.500z',
};
export const Icon = ({ name }) => html`<svg class="i" viewBox="0 0 24 24" aria-hidden="true" data-i=${name}><path d=${D[name]} /></svg>`;
