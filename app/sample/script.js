// The sample run: a real request with answers that were written in advance. No model is asked.
// It follows the same steps, events and rules as a real run, only faster.

export const PROMPT = 'I’m hosting a rooftop gig on Friday. Get the set times out of band.pdf, fix my countdown script, paint a poster and write the invite. Check if anyone on X is talking about it yet. Then put it all on one page.';

export const PARTS = [
  { id: 'p1', job: 'media', title: 'Read the band’s PDF', quote: 'Get the set times out of band.pdf', from: 900, to: 3100, model: 'gemini-4-neon', modelName: 'Gemini 4 Neon', family: 'gemini',
    ask: 'Read band.pdf and list the set times in order.',
    text: '| Time | What |\n|---|---|\n| 7:30 pm | Doors |\n| 8:00 pm | The Water Tanks |\n| 8:50 pm | Auntie’s Radio |\n| 10:15 pm | Last song |\n\nThe PDF also asks for two power sockets near the stage.' },
  { id: 'p2', job: 'code', title: 'Fix the countdown', quote: 'fix my countdown script', from: 900, to: 5700, model: 'claude-opus-5-6', modelName: 'Claude Opus 5.6', family: 'claude',
    ask: 'Find out why countdown.js shows wrong numbers and never moves, and fix it.', files: ['countdown.js'],
    lead: 'Three things were broken. `setInterval(tick(), 1000)` ran the clock once and then never again, because of the extra brackets. The hours and minutes were totals, so three days showed as 72 hours. And on Saturdays it counted down to yesterday. All three are fixed.\n\n```javascript file=countdown.js\n', file: 'countdown.js', tail: '```\n' },
  { id: 'p3', job: 'image', title: 'Paint the poster', quote: 'paint a poster', from: 900, to: 7700, model: 'gpt-image-2.6-sunburst', modelName: 'GPT Image 2.6 Sunburst', family: 'gpt', files: ['poster.webp'], shape: 'portrait',
    ask: 'A bold screen print poster for a rooftop gig, Friday 8 pm. A huge evening sun behind a city skyline, drawn like the sound hole of a guitar, with six strings of lamps across it.' },
  { id: 'p4', job: 'social', title: 'Check X', quote: 'Check if anyone on X is talking about it yet', from: 900, to: 4300, model: 'grok-4.7', modelName: 'Grok 4.7', family: 'grok',
    ask: 'Look for posts on X about the rooftop gig.',
    text: 'Nobody has posted about it yet. The poster is a good first post: put the time in the first line and the page link right under it.' },
  { id: 'p5', job: 'write', title: 'Write the invite', quote: 'write the invite', needs: ['p1'], from: 3100, to: 6300, model: 'gpt-6.3-astra', modelName: 'GPT-6.3 Astra', family: 'gpt',
    ask: 'A short, friendly invite that can be sent as a message. Include the set times.',
    text: 'Gig on my roof this Friday. Doors 7:30, The Water Tanks at 8, Auntie’s Radio at 8:50, last song 10:15. Bring something warm, it gets windy up there. Tell me if you’re coming so I can count chairs.' },
  { id: 'p6', job: 'web', title: 'Put it on one page', quote: 'put it all on one page', needs: ['p1', 'p2', 'p3', 'p5'], from: 7700, to: 12300, model: 'gpt-6.3-astra', modelName: 'GPT-6.3 Astra', family: 'gpt', files: ['index.html'],
    ask: 'One page with the poster, the working countdown, the set times and the invite with a copy button.',
    lead: 'Everything is on one page: the poster, a countdown that works, the set times, and the invite with a button to copy it.\n\n```html file=index.html\n', file: 'index.html', tail: '```\n' },
];
export const WHY = 'This mixes a PDF, code, a picture, X and writing, and no single model is best at all of them.';
export const RESULT = 'Everything is on one page: the poster, a countdown that works, the set times, and the invite with a button to copy it.\n\n{{file:index.html}}\n\n## Check X\n\nNobody has posted about it yet. The poster is a good first post: put the time in the first line and the page link right under it.\n\n{{file:countdown.js}}';
export const POSTER_WORDS = 'A bold evening poster with the words “Rooftop Gig, Friday 8 pm”. A huge pale sun sits behind a purple city, ringed like the sound hole of a guitar. Six strings of lamps cross it, and on the roof stand a water tank, three empty chairs, a cat, a microphone, an amp and a guitar.';
