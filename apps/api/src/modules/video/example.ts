// A finished plan, drawn by hand for this project. It shows the drawing agent what good looks like, and makes the sample video.
import { videoPlanSchema, type VideoPlan } from '@pulsegrid/shared';

const INK = '#17202a';
const line = `stroke="${INK}" stroke-width="11" stroke-linejoin="round" stroke-linecap="round"`;
const at = (x: number, y: number, body: string, scale = 1) => `<g transform="translate(${x} ${y})${scale === 1 ? '' : ` scale(${scale})`}">${body}</g>`;
const use = (name: string, x = 0, y = 0, scale = 1) => (x || y || scale !== 1 ? at(x, y, `<use href="#${name}"/>`, scale) : `<use href="#${name}"/>`);
const move = (name: string, body: string, opts: Record<string, string | number> = {}) =>
  `<g data-anim="${name}"${Object.entries(opts).map(([k, v]) => ` data-${k}="${v}"`).join('')}>${body}</g>`;

const flameShape = (x: number, s: number, offset: number) => at(x, 1500, move('pulse', `
  <path d="M0 0 C-52 -20 -50 -78 -14 -128 C-10 -96 6 -92 8 -112 C48 -76 54 -22 0 0Z" fill="#ff7a1a" ${line}/>
  <path d="M0 -8 C-26 -22 -24 -52 -4 -78 C2 -58 28 -34 0 -8Z" fill="#ffd23f"/>`, { at: '0 0', speed: 3, size: 0.12, offset }), s);

const puff = (x: number, y: number, r: number) => `<path transform="translate(${x} ${y}) scale(${r / 60})" d="M-58 18 C-86 -10 -58 -48 -28 -36 C-16 -70 34 -66 36 -32 C70 -36 80 8 50 22 C36 48 -34 46 -58 18Z" fill="#f7fbff" stroke="#5f7688" stroke-width="8" stroke-linejoin="round"/>`;
const steam = (x: number, y: number, height = 420, count = 5, spread = 90) => Array.from({ length: count }, (_, i) =>
  move('drift', puff(x + ((i * 53) % spread) - spread / 2, y, 38 + (i % 3) * 14), { dy: -height, dx: (i % 2 ? 1 : -1) * 40, speed: 0.75, offset: (i / count).toFixed(2) })).join('');
const jet = (x: number, y: number, dir: 1 | -1) => [0, 0.33, 0.66].map((o, i) =>
  move('drift', puff(x, y, 30 + i * 9), { dx: dir * 260, dy: -70 + i * 30, speed: 1.5, offset: o })).join('');
const bubbles = (n: number, top: number, bottom: number) => Array.from({ length: n }, (_, i) =>
  move('drift', `<circle cx="${290 + ((i * 137) % 500)}" cy="${bottom}" r="${12 + (i % 4) * 6}" fill="#e6fbff" stroke="#2387b8" stroke-width="6"/>`, { dy: top - bottom, speed: 0.9 + (i % 3) * 0.2, offset: ((i * 0.37) % 1).toFixed(2) })).join('');
const arrow = (x: number, y: number, turn: number, colour: string, size = 1) =>
  `<path transform="translate(${x} ${y}) rotate(${turn}) scale(${size})" d="M-22 -90 H22 V0 H58 L0 74 L-58 0 H-22Z" fill="${colour}" ${line}/>`;
const label = (x: number, y: number, text: string, colour = '#fff7e0', w = 60 + text.length * 34) =>
  `<g><rect x="${x - w / 2}" y="${y - 52}" width="${w}" height="84" rx="20" fill="${colour}" ${line}/><text x="${x}" y="${y + 10}" text-anchor="middle" font-family="'Segoe UI', 'Noto Sans', sans-serif" font-weight="800" font-size="50" fill="${INK}">${text}</text></g>`;

const rays = (a: string, b: string) => `<rect width="1080" height="1920" fill="${a}"/>${move('spin', Array.from({ length: 12 }, (_, i) =>
  `<path d="M540 1180 L${Math.round(540 + 1900 * Math.cos((i * Math.PI) / 6))} ${Math.round(1180 + 1900 * Math.sin((i * Math.PI) / 6))} L${Math.round(540 + 1900 * Math.cos(((i + 0.5) * Math.PI) / 6))} ${Math.round(1180 + 1900 * Math.sin(((i + 0.5) * Math.PI) / 6))}Z" fill="${b}"/>`).join(''), { at: '540 1180', speed: 7 })}`;

const meter = (level: number, reading: string, colour: string, from: number) => at(955, 640, `
  <rect x="-44" y="0" width="88" height="560" rx="44" fill="#f4fbff" ${line}/>
  <rect x="-20" y="${540 - from}" width="40" height="${from + 20}" fill="${colour}"/>
  ${move('slide', `<rect x="-20" y="${540 - level}" width="40" height="${level + 20}" rx="18" fill="${colour}"/>`, { dy: level - from, dur: 1.1 })}
  ${[80, 160, 240, 320, 400].map(y => `<path d="M44 ${y} h-22" stroke="${INK}" stroke-width="8"/>`).join('')}
  <circle cx="0" cy="590" r="78" fill="${colour}" ${line}/>
  <path d="M-16 565 q-28 14 -22 42" stroke="#fff" stroke-width="12" fill="none" stroke-linecap="round" opacity=".8"/>`)
  + move('pop', label(890, 1400, reading, '#ffffff'), { at: '890 1400', from: 0.5 });

const art = `
<g id="kitchen">
  <rect width="1080" height="1920" fill="#19a39a"/>
  ${Array.from({ length: 8 }, (_, r) => Array.from({ length: 6 }, (_, c) => ((r + c) % 2 ? '' : `<rect x="${c * 180}" y="${r * 180 + 120}" width="180" height="180" fill="#21b3a8"/>`)).join('')).join('')}
  <path d="${Array.from({ length: 9 }, (_, i) => `M0 ${i * 180 + 120} H1080`).join(' ')} ${Array.from({ length: 5 }, (_, i) => `M${(i + 1) * 180} 0 V1560`).join(' ')}" stroke="#128479" stroke-width="6"/>
  <rect x="40" y="610" width="330" height="30" rx="8" fill="#b5651d" ${line}/>
  <rect x="66" y="500" width="88" height="110" rx="14" fill="#ffc93c" ${line}/><rect x="74" y="476" width="72" height="30" rx="8" fill="#e0452f" ${line}/>
  <rect x="172" y="470" width="80" height="140" rx="14" fill="#f2f7f5" ${line}/><path d="M176 540 h72 v64 h-72z" fill="#e8772e"/><rect x="180" y="446" width="64" height="30" rx="8" fill="#355c7d" ${line}/>
  <path d="M276 610 l8 -86 h58 l8 86z" fill="#7bc950" ${line}/>
  <rect x="0" y="1560" width="1080" height="360" fill="#e9b872"/><rect x="0" y="1545" width="1080" height="46" fill="#fbe3b5" ${line}/>
  <path d="M0 1720 H1080 M360 1600 V1920 M720 1600 V1920" stroke="#b98645" stroke-width="8"/>
</g>
<g id="stove">
  <path d="M170 1560 L200 1500 H880 L910 1560Z" fill="#39424e" ${line}/>
  <path d="M250 1428 H830 M300 1428 V1500 M780 1428 V1500" stroke="${INK}" stroke-width="22" stroke-linecap="round"/>
</g>
<g id="fire">${flameShape(360, 0.62, 0)}${flameShape(480, 0.7, 0.3)}${flameShape(600, 0.7, 0.6)}${flameShape(720, 0.62, 0.8)}</g>
<g id="bigfire">${[250, 350, 450, 550, 650, 750, 840].map((x, i) => flameShape(x, 1.25 + (i % 2) * 0.3, (i * 0.27) % 1)).join('')}</g>
<g id="body">
  <rect x="70" y="1070" width="190" height="66" rx="28" fill="#2b2f36" ${line}/><rect x="820" y="1070" width="190" height="66" rx="28" fill="#2b2f36" ${line}/>
  <path d="M230 990 H850 V1330 Q850 1420 760 1420 H320 Q230 1420 230 1330Z" fill="#c4d0d8" ${line}/>
  <path d="M740 996 H844 V1330 Q844 1414 760 1414 H680 Q740 1390 740 1320Z" fill="#8fa2af"/>
  <path d="M290 1040 V1320" stroke="#f6fbff" stroke-width="30" stroke-linecap="round"/><path d="M350 1040 V1130" stroke="#f6fbff" stroke-width="16" stroke-linecap="round"/>
  <rect x="212" y="966" width="656" height="46" rx="20" fill="#dfe7ec" ${line}/>
</g>
<g id="cut">
  <path d="M230 990 H850 V1330 Q850 1420 760 1420 H320 Q230 1420 230 1330Z" fill="#fdf3d8" ${line}/>
  <path d="M252 1150 H828 V1326 Q828 1398 756 1398 H324 Q252 1398 252 1326Z" fill="#4cc3ec"/>
  ${move('bob', '<path d="M252 1160 Q324 1128 396 1160 T540 1160 T684 1160 T828 1160" stroke="#e9fbff" stroke-width="14" fill="none" stroke-linecap="round"/>', { dy: 6, speed: 1.4 })}
  <g fill="#f4b41a" stroke="${INK}" stroke-width="6">${Array.from({ length: 26 }, (_, i) => `<ellipse cx="${296 + ((i * 31 + (i % 4) * 9) % 490)}" cy="${1380 - ((i * 7) % 4) * 11}" rx="24" ry="14"/>`).join('')}</g>
  <path d="M230 990 H850 V1330 Q850 1420 760 1420 H320 Q230 1420 230 1330Z" fill="none" stroke="#9fb0bb" stroke-width="34"/>
  <path d="M230 990 H850 V1330 Q850 1420 760 1420 H320 Q230 1420 230 1330Z" fill="none" ${line}/>
  <rect x="70" y="1070" width="148" height="66" rx="28" fill="#2b2f36" ${line}/><rect x="862" y="1070" width="148" height="66" rx="28" fill="#2b2f36" ${line}/>
</g>
<g id="lid">
  <path d="M214 970 Q240 850 430 826 H650 Q840 850 866 970Z" fill="#d6e0e6" ${line}/>
  <path d="M690 836 Q830 860 858 964 H740 Q750 880 690 836Z" fill="#9bacb8"/>
  <path d="M296 920 Q330 872 420 858" stroke="#fff" stroke-width="22" fill="none" stroke-linecap="round"/>
</g>
<g id="grip"><path d="M800 930 H1010 Q1040 930 1040 962 Q1040 1000 1010 1000 H800Z" fill="#2b2f36" ${line}/><circle cx="850" cy="965" r="14" fill="#e0452f"/></g>
<g id="vent"><rect x="512" y="770" width="56" height="66" rx="8" fill="#b8892f" ${line}/></g>
<g id="weight">
  <path d="M478 778 V706 Q478 676 508 676 H572 Q602 676 602 706 V778Z" fill="#c9862b" ${line}/><path d="M572 682 Q596 686 596 710 V772 H566Z" fill="#96601a"/>
  <circle cx="540" cy="650" r="30" fill="#2b2f36" ${line}/>
</g>
<g id="ring"><ellipse cx="540" cy="985" rx="318" ry="44" fill="none" stroke="${INK}" stroke-width="54"/><ellipse cx="540" cy="985" rx="318" ry="44" fill="none" stroke="#e0452f" stroke-width="32"/><path d="M270 962 Q380 940 520 940" stroke="#ff9c8a" stroke-width="10" fill="none" stroke-linecap="round"/></g>
<g id="seal"><rect x="222" y="962" width="636" height="34" rx="16" fill="#e0452f" ${line}/></g>
<g id="plug"><circle cx="690" cy="880" r="34" fill="#f2c230" ${line}/><circle cx="690" cy="880" r="12" fill="${INK}"/></g>
<g id="cooker"><use href="#body"/><use href="#lid"/><use href="#grip"/></g>
<g id="hand">
  <path d="M-60 -20 C-20 -70 70 -84 130 -60 L420 -20 V150 L150 130 C90 140 20 120 -10 90 C-40 70 -30 40 0 40 L70 34 C20 30 -40 30 -66 14 C-80 4 -74 -12 -60 -20Z" fill="#b9764a" ${line}/>
  <path d="M290 -52 L460 -36 V168 L290 152Z" fill="#ef5b3a" ${line}/><path d="M-10 90 q40 18 90 10 M0 40 q40 -4 70 -6" stroke="${INK}" stroke-width="7" fill="none" stroke-linecap="round"/>
</g>`;

const kitchen = (body: string, fire = 'fire') => `${use('kitchen')}${use(fire)}${use('stove')}${body}`;
const danger = `<rect width="1080" height="1920" fill="#e0301e" opacity=".22"/>`;

export const EXAMPLE: VideoPlan = videoPlanSchema.parse({
  title: 'Pressure Cooker', kicker: 'How it really works', cover: 11,
  description: 'Why does a pressure cooker whistle, and why is dal ready so fast? We build one from an open pot, fixing one problem at a time.',
  hashtags: ['howitworks', 'science', 'kitchenscience', 'pressurecooker', 'india'],
  sources: [
    { title: 'Pressure cooking, Wikipedia', url: 'https://en.wikipedia.org/wiki/Pressure_cooking' },
    { title: 'How pressure cookers work, Modernist Cuisine', url: 'https://modernistcuisine.com/mc/how-pressure-cookers-work/' },
  ],
  art,
  scenes: [
    { say: 'You want dal, fast. So you boil it in an open pot.', key: ['open pot'], camera: 'push', draw: kitchen(`${steam(540, 960, 460, 6, 420)}${use('body')}${move('slide', at(690, 760, use('hand')), { dx: 500, dur: 0.5 })}`) },
    { say: 'But water has a limit. At hundred degrees, it just turns into steam.', key: ['hundred', 'degrees'], camera: 'still', draw: `${rays('#2f9fd8', '#3fb0e8')}${at(-60, 40, `${steam(540, 1000, 420, 6, 420)}${use('cut')}${bubbles(9, 1170, 1370)}`, 0.94)}${meter(300, '100°C', '#f0442c', 60)}` },
    { say: 'More flame? Still hundred degrees. You only waste gas.', key: ['waste', 'gas'], camera: 'shake', draw: `${kitchen(`${steam(540, 960, 500, 9, 460)}${use('body')}`, 'bigfire')}${meter(300, '100°C', '#f0442c', 298)}` },
    { say: 'So put a lid on it. The steam just pushes it up and escapes.', key: ['lid'], camera: 'push', draw: kitchen(`${jet(230, 960, -1)}${jet(850, 960, 1)}${use('body')}${move('slide', move('bob', use('lid', 0, -26), { dy: 20, speed: 3.5 }), { dy: -500, dur: 0.45 })}`) },
    { say: 'Lock the lid. Now steam leaks from the gap.', key: ['Lock', 'leaks'], camera: 'right', draw: `${rays('#f6a723', '#fbb73c')}${use('body')}${use('lid')}${move('slide', use('grip'), { dx: 340, dur: 0.4 })}${jet(220, 985, -1)}${jet(860, 1000, 1)}${move('pop', arrow(190, 800, -40, '#e6248c', 0.9), { at: '190 800', from: 0.7 })}` },
    { say: 'Add a rubber ring. The gap is sealed, and pressure starts to climb.', key: ['rubber', 'ring'], camera: 'down', draw: `${rays('#7046c9', '#7d55d6')}${use('body')}${move('slide', use('ring'), { dy: -330, from: 0.2, dur: 0.7 })}${move('slide', use('lid', 0, -230), { dy: -160, dur: 0.6 })}${move('pop', label(540, 1180, 'RUBBER RING', '#ffd23f'), { at: '540 1180', from: 0.9 })}` },
    { say: 'Now the steam has nowhere to go. It presses down on the water.', key: ['presses', 'down'], camera: 'push', draw: `${rays('#0f8f86', '#17a097')}${use('cut')}${use('seal')}${use('lid')}${bubbles(6, 1180, 1370)}${[350, 540, 730].map((x, i) => move('bob', arrow(x, 1070, 0, '#e6248c', 0.75), { dy: 16, speed: 1.6, offset: i * 0.15 })).join('')}` },
    { say: 'Under that pressure, water gets to about hundred and twenty degrees.', key: ['hundred', 'twenty', 'degrees'], camera: 'still', draw: `${rays('#d93a2b', '#e64c3a')}${at(-60, 40, `${use('cut')}${use('seal')}${use('lid')}${bubbles(10, 1170, 1370)}`, 0.94)}${meter(430, '120°C', '#ff7a1a', 300)}` },
    { say: 'That extra heat cooks dal in a fraction of the time.', key: ['fraction'], camera: 'pull', draw: `${use('kitchen')}
      ${steam(420, 1270, 380, 5, 260)}
      <path d="M130 1290 H710 Q700 1560 520 1570 H320 Q140 1560 130 1290Z" fill="#ef5b3a" ${line}/><ellipse cx="420" cy="1290" rx="290" ry="66" fill="#ffd9b0" ${line}/><ellipse cx="420" cy="1294" rx="250" ry="48" fill="#f4b41a"/>
      <path d="M330 1284 q30 -26 60 0 M450 1300 q30 -22 54 2" stroke="#2f8f3a" stroke-width="16" fill="none" stroke-linecap="round"/><path d="M180 1360 Q200 1480 280 1530" stroke="#ff9c7d" stroke-width="20" fill="none" stroke-linecap="round"/>
      ${move('pop', at(800, 880, `<circle r="190" fill="#fffdf4" ${line}/><path d="M0 0 L0 -190 A190 190 0 0 1 164 95Z" fill="#7bc950"/><circle r="190" fill="none" ${line}/>${Array.from({ length: 12 }, (_, i) => `<path transform="rotate(${i * 30})" d="M0 -166 V-144" stroke="${INK}" stroke-width="10"/>`).join('')}${move('spin', '<path d="M0 20 V-140" stroke="#e0452f" stroke-width="16" stroke-linecap="round"/>', { at: '0 0', speed: 200 })}<circle r="16" fill="${INK}"/>`), { at: '800 880' })}` },
    { say: 'But the pressure keeps rising. Now you have a bomb.', key: ['bomb'], camera: 'shake', draw: `${rays('#b3170f', '#cf2a1c')}${use('bigfire')}${use('stove')}${move('shake', `${use('cooker')}<path d="M440 1130 l70 60 m0 -60 l-70 60 M580 1130 l70 60 m0 -60 l-70 60 M470 1300 q75 -56 150 0" stroke="${INK}" stroke-width="20" fill="none" stroke-linecap="round"/>`, { size: 12 })}${move('pulse', danger, { size: 0.02, speed: 3 })}
      ${[[130, 800, -40], [540, 700, 0], [950, 800, 40]].map(([x, y, r], i) => move('pulse', arrow(x!, y!, r! + 180, '#ffd23f', 0.9), { at: `${x} ${y}`, size: 0.16, speed: 3, offset: i * 0.2 })).join('')}` },
    { say: 'So make a small hole on top, and place a weight on it.', key: ['weight'], camera: 'push', draw: `${rays('#2f9fd8', '#3fb0e8')}${use('cooker')}${use('vent')}${move('slide', `${use('weight')}${at(596, 690, use('hand'), 0.8)}`, { dy: -380, dx: 60, from: 0.8, dur: 0.6 })}` },
    { say: 'Too much pressure? Steam lifts the weight. That is your whistle!', key: ['whistle'], camera: 'shake', draw: kitchen(`${steam(540, 740, 560, 8, 150)}${use('cooker')}${use('vent')}${jet(500, 770, -1)}${jet(580, 770, 1)}${move('bob', use('weight', 0, -34), { dy: 22, speed: 4 })}${move('pulse', `<path d="M350 640 q-46 50 0 100 M290 600 q-80 90 0 180 M730 640 q46 50 0 100 M790 600 q80 90 0 180" stroke="#ffd23f" stroke-width="18" fill="none" stroke-linecap="round"/>`, { at: '540 690', size: 0.07, speed: 4 })}`) },
    { say: 'And if that hole gets blocked, a small metal plug melts and lets the steam out.', key: ['plug', 'melts'], camera: 'left', draw: `${rays('#7046c9', '#7d55d6')}${use('cooker')}${use('vent')}${use('weight')}${move('vanish', use('plug'), { from: 1.9, dur: 0.3 })}${move('fade', `<circle cx="690" cy="880" r="30" fill="${INK}"/>${steam(700, 850, 420, 6, 60)}`, { from: 2 })}${move('pop', `<path d="M740 640 L704 842" stroke="#ffd23f" stroke-width="16"/>${label(750, 600, 'SAFETY PLUG', '#ffd23f', 390)}`, { at: '750 600', from: 0.5 })}` },
    { say: 'A pot, a ring, a weight, and a plug. That is a pressure cooker.', key: ['pressure', 'cooker'], camera: 'pull', draw: `${rays('#0f8f86', '#17a097')}${at(108, 390, use('body'), 0.8)}${move('slide', at(108, 330, use('ring'), 0.8), { dy: -120, from: 0.4, dur: 0.4 })}${move('slide', at(108, 230, `${use('lid')}${use('plug')}${use('vent')}`, 0.8), { dy: -160, from: 0.7, dur: 0.4 })}${move('slide', at(108, 140, use('weight'), 0.8), { dy: -200, from: 1, dur: 0.4 })}
      ${[[250, 700, 'WEIGHT', 0.9], [880, 830, 'PLUG', 1.2], [880, 960, 'RING', 0.5], [540, 1390, 'POT', 0.1]].map(([x, y, t, d]) => move('pop', label(x as number, y as number, t as string), { at: `${x} ${y}`, from: d as number })).join('')}` },
    { say: 'So when it whistles, it is not shouting. It is keeping you safe.', key: ['keeping', 'you', 'safe'], camera: 'push', draw: kitchen(`${steam(540, 740, 480, 6, 130)}${use('cooker')}${use('vent')}${move('bob', use('weight', 0, -20), { dy: 12, speed: 3 })}<path d="M446 1150 q30 -40 60 0 M574 1150 q30 -40 60 0 M456 1240 q84 84 168 0" stroke="${INK}" stroke-width="18" fill="none" stroke-linecap="round"/><ellipse cx="410" cy="1220" rx="34" ry="20" fill="#ff8f7a"/><ellipse cx="670" cy="1220" rx="34" ry="20" fill="#ff8f7a"/>`) },
  ],
});

/** The same film told in Hindi. */
const HINDI_LINES: [string, string[]][] = [
  ['दाल जल्दी पकानी है? तो खुले बर्तन में उबालते हैं।', ['खुले', 'बर्तन']],
  ['पर रुको! पानी सौ डिग्री पर अटक जाता है, और भाप बन जाता है।', ['सौ', 'डिग्री']],
  ['आँच बढ़ा दें तो? अब भी सौ डिग्री! बस गैस बर्बाद।', ['गैस', 'बर्बाद']],
  ['अच्छा, ढक्कन लगा दें? भाप उसे उठाकर निकल जाती है।', ['ढक्कन']],
  ['और ढक्कन लॉक कर दें तो? अब भाप किनारे से निकल रही है।', ['लॉक', 'किनारे']],
  ['तो बीच में एक रबर की रिंग लगाओ। रास्ता बंद, और दबाव बढ़ने लगा!', ['रबर', 'रिंग']],
  ['अब भाप जाए तो जाए कहाँ? वो पानी को नीचे दबाने लगती है।', ['नीचे', 'दबाने']],
  ['और यहीं होता है कमाल! पानी करीब एक सौ बीस डिग्री तक पहुँच जाता है।', ['एक', 'सौ', 'बीस', 'डिग्री']],
  ['इसी ज़्यादा गर्मी से दाल झटपट पक जाती है।', ['झटपट']],
  ['लेकिन दबाव तो बढ़ता ही जा रहा है... ये तो बम बन गया!', ['बम']],
  ['तो ऊपर एक छोटा सा छेद करो, और उस पर एक वज़न रख दो।', ['वज़न']],
  ['दबाव ज़्यादा हुआ, तो भाप वज़न को उठा देती है। यही तो है सीटी!', ['सीटी']],
  ['और अगर वो छेद ही बंद हो जाए? तब एक छोटा सा प्लग पिघलकर भाप निकाल देता है।', ['प्लग', 'पिघलकर']],
  ['बर्तन, रिंग, वज़न और प्लग। बस, बन गया प्रेशर कुकर!', ['प्रेशर', 'कुकर']],
  ['तो अगली बार सीटी बजे, तो समझना, वो चिल्ला नहीं रहा, आपको बचा रहा है।', ['बचा', 'रहा']],
];
const HINDI_LABELS: Record<string, string> = { 'RUBBER RING': 'रबर रिंग', 'SAFETY PLUG': 'सेफ़्टी प्लग', WEIGHT: 'वज़न', PLUG: 'प्लग', RING: 'रिंग', POT: 'बर्तन' };
export const EXAMPLE_HINDI: VideoPlan = videoPlanSchema.parse({
  ...EXAMPLE, title: 'प्रेशर कुकर', kicker: 'सीटी क्यों बजाता है?',
  scenes: EXAMPLE.scenes.map((s, i) => ({ ...s, say: HINDI_LINES[i]![0], key: HINDI_LINES[i]![1], draw: s.draw.replace(/>(RUBBER RING|SAFETY PLUG|WEIGHT|PLUG|RING|POT)</g, (_, w) => `>${HINDI_LABELS[w]}<`) })),
});
