/**
 * AniTrack - Permanent Master Franchise & Watch Order Database (js/watch-order-db.js)
 *
 * Architecture:
 * - MASTER_FRANCHISES: Permanent franchise metadata (independent of user's library)
 * - MASTER_ENTRIES: Canonical anime entry records keyed by stable entryId
 * - MASTER_WATCH_ORDERS: Verified order sequences (recommended, release, chronological, completionist, alternative)
 * - Extensible Update Overlay: Imported/updated franchises merge safely without touching user progress
 *
 * References: https://animeinorder.com/ , https://animeinorder.com/series , https://chiaki.site/?/tools/watch_order
 * Note: Only verified IDs and relationships are included. Unavailable order types are intentionally omitted.
 */

const WatchOrderDB = {
    SCHEMA_VERSION: 2,
    LAST_VERIFIED_DATE: '2026-12-19',

    ORDER_TYPE_LABELS: {
        recommended: 'Recommended Order',
        broadcast: 'Broadcast Order (Chiaki)',
        release: 'Release Order',
        chronological: 'Chronological Order',
        completionist: 'Completionist Order',
        alternative: 'Alternative Route',
        reading: 'Reading Order',
        reading_recommended: 'Recommended Reading Order',
        reading_release: 'Reading Order (Release)',
        reading_chronological: 'Reading Order (Chronological)',
        custom: 'Custom Personal Order'
    },

    makePosterURI(title, accent = '#00f0ff', secondary = '#6366f1', tag = 'FRANCHISE') {
        const clean = String(title || 'Anime').replace(/[<>&"']/g, '');
        const words = clean.split(/\s+/).filter(Boolean).slice(0, 3);
        const initials = words.map(w => (w[0] || '').toUpperCase()).join('').slice(0, 3) || 'AT';
        const line1 = clean.length > 20 ? clean.slice(0, 19) + '…' : clean;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450" viewBox="0 0 300 450">
            <defs>
                <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stop-color="#0f172a"/>
                    <stop offset="55%" stop-color="#020617"/>
                    <stop offset="100%" stop-color="${secondary}" stop-opacity="0.45"/>
                </linearGradient>
                <linearGradient id="ring" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stop-color="${accent}"/>
                    <stop offset="100%" stop-color="${secondary}"/>
                </linearGradient>
            </defs>
            <rect width="300" height="450" fill="url(#bg)"/>
            <circle cx="150" cy="172" r="78" fill="none" stroke="url(#ring)" stroke-width="3" opacity="0.72"/>
            <circle cx="150" cy="172" r="64" fill="#0f172a" fill-opacity="0.88" stroke="${accent}" stroke-opacity="0.28" stroke-width="1.5"/>
            <text x="150" y="185" text-anchor="middle" fill="${accent}" font-family="Inter, sans-serif" font-size="42" font-weight="900" letter-spacing="2">${initials}</text>
            <rect x="64" y="284" width="172" height="24" rx="12" fill="${accent}" fill-opacity="0.14" stroke="${accent}" stroke-opacity="0.35"/>
            <text x="150" y="300" text-anchor="middle" fill="${accent}" font-family="Inter, sans-serif" font-size="10" font-weight="800" letter-spacing="1.6">${tag}</text>
            <text x="150" y="346" text-anchor="middle" fill="#f8fafc" font-family="Inter, sans-serif" font-size="17" font-weight="800">${line1}</text>
            <text x="150" y="370" text-anchor="middle" fill="#94a3b8" font-family="Inter, sans-serif" font-size="10" font-weight="600">AniTrack Master Watch Order</text>
        </svg>`;
        return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    },

    // Normalized stores (populated on init)
    MASTER_FRANCHISES: {},
    MASTER_ENTRIES: {},
    MASTER_WATCH_ORDERS: {},
    _rawDbExtras: {},
    _rawFranchises: {},
    _activeSource: 'baseline', // 'baseline' | 'published' | 'local_draft'
    _activeMeta: null,
    _customUpdates: { franchises: {}, entries: {}, watchOrders: {}, lastUpdatedDate: null },
    _initialized: false,

    _buildRawFranchises() {
        return [
            {
                id: 'fr-naruto',
                name: 'Naruto',
                alternativeNames: ['Naruto Franchise', 'Naruto Shippuden', 'Boruto', 'Narutoverse'],
                description: 'Follow Naruto Uzumaki from his academy days through the Fourth Great Ninja War and into the next generation.',
                adaptationStatus: 'manga_ongoing',
                adaptationNotes: 'Naruto manga fully adapted; Boruto era continues.',
                accent: '#f97316',
                secondary: '#38bdf8',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'naruto-tv', title: 'Naruto', romaji: 'Naruto', japanese: 'ナルト', aliases: ['naruto classic'], year: 2002, format: 'TV Series', episodes: 220, role: 'essential', note: 'Original series. Episodes 136–219 are mostly anime-original filler.' },
                    { key: 'naruto-m1', title: 'Naruto the Movie: Ninja Clash in the Land of Snow', romaji: 'Gekijouban Naruto: Daikatsugeki! Yuki Hime Ninpocho Dattebayo!', year: 2004, format: 'Movie', episodes: 1, role: 'side_story', note: 'Optional early Team 7 side story movie.' },
                    { key: 'naruto-shippuden', title: 'Naruto: Shippuden', romaji: 'Naruto: Shippuuden', japanese: 'ナルト 疾風伝', aliases: ['naruto shippuuden'], year: 2007, format: 'TV Series', episodes: 500, role: 'essential', relation: 'Sequel', note: 'Main continuation; filler guides recommended.' },
                    { key: 'naruto-road-to-ninja', title: 'Road to Ninja: Naruto the Movie', romaji: 'Road to Ninja: Naruto the Movie', year: 2012, format: 'Movie', episodes: 1, role: 'optional', note: 'Alternate-world theatrical story.' },
                    { key: 'naruto-the-last', title: 'The Last: Naruto the Movie', romaji: 'The Last: Naruto the Movie', japanese: 'THE LAST -NARUTO THE MOVIE-', year: 2014, format: 'Movie', episodes: 1, role: 'essential', relation: 'Sequel', note: 'Canon film taking place before the Shippuden finale.' },
                    { key: 'boruto-movie', title: 'Boruto: Naruto the Movie', romaji: 'Boruto: Naruto the Movie', year: 2015, format: 'Movie', episodes: 1, role: 'optional', note: 'Original movie retold in expanded form inside the Boruto TV series.' },
                    { key: 'boruto-tv', title: 'Boruto: Naruto Next Generations', romaji: 'Boruto: Naruto Next Generations', japanese: 'BORUTO-ボルト- NARUTO NEXT GENERATIONS', aliases: ['boruto'], year: 2017, format: 'TV Series', episodes: 293, role: 'side_story', relation: 'Sequel', note: 'Next-generation sequel series.' }
                ],
                orders: {
                    recommended: ['naruto-tv', 'naruto-shippuden', 'naruto-the-last'],
                    release: ['naruto-tv', 'naruto-m1', 'naruto-shippuden', 'naruto-road-to-ninja', 'naruto-the-last', 'boruto-movie', 'boruto-tv'],
                    chronological: ['naruto-tv', 'naruto-m1', 'naruto-shippuden', 'naruto-road-to-ninja', 'naruto-the-last', 'boruto-tv'],
                    completionist: ['naruto-tv', 'naruto-m1', 'naruto-shippuden', 'naruto-road-to-ninja', 'naruto-the-last', 'boruto-movie', 'boruto-tv']
                }
            },
            {
                id: 'fr-one-piece',
                name: 'One Piece',
                alternativeNames: ['One Piece Franchise', 'Straw Hat Crew'],
                description: 'Monkey D. Luffy and the Straw Hat Pirates sail the Grand Line in search of the legendary treasure, One Piece.',
                adaptationStatus: 'manga_ongoing',
                adaptationNotes: 'Long-running ongoing manga adaptation.',
                accent: '#ef4444',
                secondary: '#f59e0b',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'op-tv', title: 'One Piece', romaji: 'One Piece', japanese: 'ワンピース', year: 1999, format: 'TV Series', episodes: 0, role: 'essential', note: 'Start from episode 1. Ongoing continuous series.' },
                    { key: 'op-strong-world', title: 'One Piece Film: Strong World', romaji: 'One Piece Film: Strong World', year: 2009, format: 'Movie', episodes: 1, role: 'optional', note: 'Best watched around Thriller Bark / post-Episode 381.' },
                    { key: 'op-film-z', title: 'One Piece Film: Z', romaji: 'One Piece Film: Z', year: 2012, format: 'Movie', episodes: 1, role: 'optional', note: 'Post-Fishman Island theatrical side story.' },
                    { key: 'op-film-gold', title: 'One Piece Film: Gold', romaji: 'One Piece Film: Gold', year: 2016, format: 'Movie', episodes: 1, role: 'optional', note: 'Best watched after Dressrosa.' },
                    { key: 'op-stampede', title: 'One Piece: Stampede', romaji: 'One Piece: Stampede', year: 2019, format: 'Movie', episodes: 1, role: 'optional', note: '20th anniversary festival film; post-Whole Cake Island.' },
                    { key: 'op-film-red', title: 'One Piece Film: Red', romaji: 'One Piece Film: Red', japanese: 'ONE PIECE FILM RED', year: 2022, format: 'Movie', episodes: 1, role: 'optional', note: 'Features Shanks & Uta; best watched during/after Wano.' }
                ],
                orders: {
                    recommended: ['op-tv'],
                    release: ['op-tv', 'op-strong-world', 'op-film-z', 'op-film-gold', 'op-stampede', 'op-film-red'],
                    completionist: ['op-tv', 'op-strong-world', 'op-film-z', 'op-film-gold', 'op-stampede', 'op-film-red']
                }
            },
            {
                id: 'fr-dragon-ball',
                name: 'Dragon Ball',
                alternativeNames: ['Dragon Ball Series', 'DBZ', 'Dragon Ball Z', 'Dragon Ball Super'],
                description: 'Goku and his allies defend Earth and the multiverse across martial arts tournaments, galactic empires, and godly battles.',
                adaptationStatus: 'manga_ongoing',
                adaptationNotes: 'Classic manga fully adapted; Super and Daima continue the legacy.',
                accent: '#f59e0b',
                secondary: '#ef4444',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'db-og', title: 'Dragon Ball', romaji: 'Dragon Ball', japanese: 'ドラゴンボール', year: 1986, format: 'TV Series', episodes: 153, role: 'essential', note: 'Goku’s childhood adventures and early tournaments.' },
                    { key: 'dbz', title: 'Dragon Ball Z', romaji: 'Dragon Ball Z', japanese: 'ドラゴンボールZ', aliases: ['dbz'], year: 1989, format: 'TV Series', episodes: 291, role: 'essential', relation: 'Sequel', note: 'Original broadcast adaptation of Saiyan through Buu sagas.' },
                    { key: 'dbz-kai', title: 'Dragon Ball Z Kai', romaji: 'Dragon Ball Kai', japanese: 'ドラゴンボール改', aliases: ['dragon ball kai'], year: 2009, format: 'Recap Episode', episodes: 167, role: 'optional', note: 'Remastered filler-reduced cut of Dragon Ball Z (alternative to DBZ).' },
                    { key: 'db-gt', title: 'Dragon Ball GT', romaji: 'Dragon Ball GT', japanese: 'ドラゴンボールGT', year: 1996, format: 'Spin-off', episodes: 64, role: 'side_story', note: 'Anime-original alternate continuation after DBZ.' },
                    { key: 'dbz-bog', title: 'Dragon Ball Z: Battle of Gods', romaji: 'Dragon Ball Z: Kami to Kami', year: 2013, format: 'Movie', episodes: 1, role: 'optional', note: 'Retold in Dragon Ball Super Episodes 1–14.' },
                    { key: 'dbz-rof', title: 'Dragon Ball Z: Resurrection \'F\'', romaji: 'Dragon Ball Z: Fukkatsu no "F"', year: 2015, format: 'Movie', episodes: 1, role: 'optional', note: 'Retold in Dragon Ball Super Episodes 15–27.' },
                    { key: 'db-super', title: 'Dragon Ball Super', romaji: 'Dragon Ball Super', japanese: 'ドラゴンボール超', year: 2015, format: 'TV Series', episodes: 131, role: 'essential', relation: 'Sequel', note: 'Canon continuation set after the defeat of Majin Buu.' },
                    { key: 'db-super-broly', title: 'Dragon Ball Super: Broly', romaji: 'Dragon Ball Super: Broly', japanese: 'ドラゴンボール超 ブロリー', year: 2018, format: 'Movie', episodes: 1, role: 'essential', relation: 'Sequel', note: 'Canon film following the Tournament of Power.' },
                    { key: 'db-super-hero', title: 'Dragon Ball Super: Super Hero', romaji: 'Dragon Ball Super: Super Hero', year: 2022, format: 'Movie', episodes: 1, role: 'essential', relation: 'Sequel', note: 'Canon film focusing on Gohan and Piccolo.' },
                    { key: 'db-daima', title: 'Dragon Ball Daima', romaji: 'Dragon Ball Daima', japanese: 'ドラゴンボールDAIMA', year: 2024, format: 'TV Series', episodes: 20, role: 'side_story', note: 'Set between DBZ (Buu Saga) and Dragon Ball Super.' }
                ],
                orders: {
                    recommended: ['db-og', 'dbz-kai', 'db-super', 'db-super-broly', 'db-super-hero'],
                    release: ['db-og', 'dbz', 'db-gt', 'dbz-kai', 'dbz-bog', 'dbz-rof', 'db-super', 'db-super-broly', 'db-super-hero', 'db-daima'],
                    chronological: ['db-og', 'dbz', 'db-daima', 'db-super', 'db-super-broly', 'db-super-hero'],
                    completionist: ['db-og', 'dbz', 'dbz-kai', 'dbz-bog', 'dbz-rof', 'db-super', 'db-super-broly', 'db-super-hero', 'db-daima', 'db-gt'],
                    alternative: ['db-og', 'dbz', 'db-gt']
                }
            },
            {
                id: 'fr-bleach',
                name: 'Bleach',
                alternativeNames: ['Bleach Series', 'Bleach TYBW', 'Thousand-Year Blood War'],
                description: 'Ichigo Kurosaki gains the powers of a Soul Reaper and protects the living world and Soul Society from Hollows and Quincy threats.',
                adaptationStatus: 'incomplete_adaptation',
                adaptationNotes: 'Original anime completed through Fullbring; final arc airing as TYBW.',
                accent: '#f97316',
                secondary: '#1e293b',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'bleach-tv', title: 'Bleach', romaji: 'Bleach', japanese: 'ブリーチ', year: 2004, format: 'TV Series', episodes: 366, role: 'essential', note: 'Original TV run. Filler arcs can be skipped.' },
                    { key: 'bleach-m1', title: 'Bleach: Memories of Nobody', romaji: 'Bleach the Movie: Memories of Nobody', year: 2006, format: 'Movie', episodes: 1, role: 'optional', note: 'Standalone theatrical movie; referenced briefly in canon.' },
                    { key: 'bleach-hell', title: 'Bleach: Hell Verse', romaji: 'Bleach the Movie: Jigoku-hen', year: 2010, format: 'Movie', episodes: 1, role: 'optional', note: 'Non-canon movie after the Arrancar arc.' },
                    { key: 'bleach-tybw-1', title: 'Bleach: Thousand-Year Blood War', romaji: 'Bleach: Sennen Kessen-hen', japanese: 'BLEACH 千年血戦篇', year: 2022, format: 'Season', episodes: 13, role: 'essential', relation: 'Sequel', note: 'Part 1 of the final manga arc.' },
                    { key: 'bleach-tybw-2', title: 'Bleach: Thousand-Year Blood War - The Separation', romaji: 'Bleach: Sennen Kessen-hen - Ketsubetsu-tan', year: 2023, format: 'Season', episodes: 13, role: 'essential', relation: 'Sequel', note: 'Part 2 of the final arc.' },
                    { key: 'bleach-tybw-3', title: 'Bleach: Thousand-Year Blood War - The Conflict', romaji: 'Bleach: Sennen Kessen-hen - Soukoku-tan', year: 2024, format: 'Season', episodes: 14, role: 'essential', relation: 'Sequel', note: 'Part 3 of the final arc.' }
                ],
                orders: {
                    recommended: ['bleach-tv', 'bleach-tybw-1', 'bleach-tybw-2', 'bleach-tybw-3'],
                    release: ['bleach-tv', 'bleach-m1', 'bleach-hell', 'bleach-tybw-1', 'bleach-tybw-2', 'bleach-tybw-3'],
                    completionist: ['bleach-tv', 'bleach-m1', 'bleach-hell', 'bleach-tybw-1', 'bleach-tybw-2', 'bleach-tybw-3']
                }
            },
            {
                id: 'fr-attack-on-titan',
                name: 'Attack on Titan',
                alternativeNames: ['Shingeki no Kyojin', 'AoT', 'SnK'],
                description: 'Humanity fights for survival behind colossal walls against man-eating Titans in a linear, high-stakes mystery saga.',
                adaptationStatus: 'complete_adaptation',
                adaptationNotes: 'Complete adaptation through The Final Chapters.',
                accent: '#38bdf8',
                secondary: '#ef4444',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'aot-s1', title: 'Attack on Titan', romaji: 'Shingeki no Kyojin', japanese: '進撃の巨人', aliases: ['attack on titan season 1'], year: 2013, format: 'TV Series', episodes: 25, role: 'essential' },
                    { key: 'aot-recap-1', title: 'Attack on Titan: Crimson Bow and Arrow', romaji: 'Shingeki no Kyojin Movie 1: Guren no Yumiya', year: 2014, format: 'Recap Movie', episodes: 1, role: 'recap', note: 'Compilation of Season 1 Episodes 1–13.' },
                    { key: 'aot-recap-2', title: 'Attack on Titan: Wings of Freedom', romaji: 'Shingeki no Kyojin Movie 2: Jiyuu no Tsubasa', year: 2015, format: 'Recap Movie', episodes: 1, role: 'recap', note: 'Compilation of Season 1 Episodes 14–25.' },
                    { key: 'aot-ova-ilse', title: 'Attack on Titan: Ilse\'s Notebook', romaji: 'Shingeki no Kyojin OVA', year: 2013, format: 'OVA', episodes: 3, role: 'side_story', note: 'Watch between Season 1 and Season 2.' },
                    { key: 'aot-ova-no-regrets', title: 'Attack on Titan: No Regrets', romaji: 'Shingeki no Kyojin: Kuinaki Sentaku', year: 2014, format: 'OVA', episodes: 2, role: 'side_story', note: 'Levi Ackerman backstory; best watched after Season 2 or 3 Part 1.' },
                    { key: 'aot-s2', title: 'Attack on Titan Season 2', romaji: 'Shingeki no Kyojin Season 2', year: 2017, format: 'Season', episodes: 12, role: 'essential', relation: 'Sequel' },
                    { key: 'aot-s3-1', title: 'Attack on Titan Season 3', romaji: 'Shingeki no Kyojin Season 3', aliases: ['attack on titan season 3 part 1'], year: 2018, format: 'Season', episodes: 12, role: 'essential', relation: 'Sequel' },
                    { key: 'aot-ova-lost-girls', title: 'Attack on Titan: Lost Girls', romaji: 'Shingeki no Kyojin: Lost Girls', year: 2017, format: 'OVA', episodes: 3, role: 'side_story', note: 'Annie & Mikasa side stories; best after Season 3 Part 1.' },
                    { key: 'aot-s3-2', title: 'Attack on Titan Season 3 Part 2', romaji: 'Shingeki no Kyojin Season 3 Part 2', year: 2019, format: 'Season', episodes: 10, role: 'essential', relation: 'Sequel' },
                    { key: 'aot-s4-1', title: 'Attack on Titan Final Season', romaji: 'Shingeki no Kyojin: The Final Season', aliases: ['attack on titan season 4'], year: 2020, format: 'Season', episodes: 16, role: 'essential', relation: 'Sequel' },
                    { key: 'aot-s4-2', title: 'Attack on Titan Final Season Part 2', romaji: 'Shingeki no Kyojin: The Final Season Part 2', year: 2022, format: 'Season', episodes: 12, role: 'essential', relation: 'Sequel' },
                    { key: 'aot-final-1', title: 'Attack on Titan Final Season: The Final Chapters Special 1', romaji: 'Shingeki no Kyojin: The Final Season - Kanketsu-hen Zenpen', aliases: ['the final chapters special 1'], year: 2023, format: 'Special', episodes: 1, role: 'essential', relation: 'Sequel' },
                    { key: 'aot-final-2', title: 'Attack on Titan Final Season: The Final Chapters Special 2', romaji: 'Shingeki no Kyojin: The Final Season - Kanketsu-hen Kouhen', aliases: ['the final chapters special 2'], year: 2023, format: 'Special', episodes: 1, role: 'essential', relation: 'Sequel' },
                    { key: 'aot-last-attack', title: 'Attack on Titan: The Last Attack', romaji: 'Shingeki no Kyojin Movie: Kanketsu-hen - The Last Attack', year: 2024, format: 'Movie', episodes: 1, role: 'recap', note: 'Theatrical compilation of Final Chapters Specials 1 & 2.' }
                ],
                orders: {
                    recommended: ['aot-s1', 'aot-s2', 'aot-s3-1', 'aot-s3-2', 'aot-s4-1', 'aot-s4-2', 'aot-final-1', 'aot-final-2'],
                    release: ['aot-s1', 'aot-ova-ilse', 'aot-ova-no-regrets', 'aot-recap-1', 'aot-recap-2', 'aot-s2', 'aot-ova-lost-girls', 'aot-s3-1', 'aot-s3-2', 'aot-s4-1', 'aot-s4-2', 'aot-final-1', 'aot-final-2', 'aot-last-attack'],
                    completionist: ['aot-s1', 'aot-ova-ilse', 'aot-s2', 'aot-ova-no-regrets', 'aot-s3-1', 'aot-ova-lost-girls', 'aot-s3-2', 'aot-s4-1', 'aot-s4-2', 'aot-final-1', 'aot-final-2']
                }
            },
            {
                id: 'fr-fate',
                name: 'Fate Series',
                alternativeNames: ['Fate', 'Fate/stay night', 'Fate/Zero', 'Type-Moon Fate'],
                description: 'Seven mages summon heroic spirits to fight in the Holy Grail War across interconnected routes, prequels, and alternate timelines.',
                adaptationStatus: 'not_applicable',
                adaptationNotes: 'Adapted from visual novels, light novels, and mobile RPG routes.',
                accent: '#ec4899',
                secondary: '#6366f1',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'fate-sn-2006', title: 'Fate/stay night', romaji: 'Fate/stay night', japanese: 'Fate/stay night', aliases: ['fate stay night 2006'], year: 2006, format: 'TV Series', episodes: 24, role: 'optional', note: 'Studio Deen adaptation blending the Fate route.' },
                    { key: 'fate-zero', title: 'Fate/Zero', romaji: 'Fate/Zero', japanese: 'Fate/Zero', year: 2011, format: 'TV Series', episodes: 25, role: 'essential', relation: 'Prequel', note: 'Prequel to Fate/stay night; best watched after UBW & Heaven’s Feel to avoid spoilers.' },
                    { key: 'fate-ubw-0', title: 'Fate/stay night: Unlimited Blade Works Prologue', romaji: 'Fate/stay night: Unlimited Blade Works - Prologue', year: 2014, format: 'Special', episodes: 1, role: 'essential', note: 'Episode 0 introducing Rin Tohsaka.' },
                    { key: 'fate-ubw', title: 'Fate/stay night: Unlimited Blade Works', romaji: 'Fate/stay night: Unlimited Blade Works', japanese: 'Fate/stay night [Unlimited Blade Works]', aliases: ['unlimited blade works'], year: 2014, format: 'TV Series', episodes: 25, role: 'essential', note: 'Recommended modern starting point for newcomers.' },
                    { key: 'fate-hf-1', title: 'Fate/stay night: Heaven\'s Feel - I. Presage Flower', romaji: 'Fate/stay night Movie: Heaven\'s Feel - I. Presage Flower', year: 2017, format: 'Movie', episodes: 1, role: 'essential' },
                    { key: 'fate-hf-2', title: 'Fate/stay night: Heaven\'s Feel - II. Lost Butterfly', romaji: 'Fate/stay night Movie: Heaven\'s Feel - II. Lost Butterfly', year: 2019, format: 'Movie', episodes: 1, role: 'essential' },
                    { key: 'fate-hf-3', title: 'Fate/stay night: Heaven\'s Feel - III. Spring Song', romaji: 'Fate/stay night Movie: Heaven\'s Feel - III. Spring Song', year: 2020, format: 'Movie', episodes: 1, role: 'essential' },
                    { key: 'fate-apocrypha', title: 'Fate/Apocrypha', romaji: 'Fate/Apocrypha', year: 2017, format: 'Spin-off', episodes: 25, role: 'side_story', note: 'Standalone alternate timeline war.' },
                    { key: 'fate-fgo-babylonia', title: 'Fate/Grand Order: Absolute Demonic Front - Babylonia', romaji: 'Fate/Grand Order: Zettai Majuu Sensen Babylonia', year: 2019, format: 'Spin-off', episodes: 21, role: 'side_story', note: 'Best watched after FGO: First Order special.' }
                ],
                orders: {
                    recommended: ['fate-ubw-0', 'fate-ubw', 'fate-hf-1', 'fate-hf-2', 'fate-hf-3', 'fate-zero'],
                    release: ['fate-sn-2006', 'fate-zero', 'fate-ubw-0', 'fate-ubw', 'fate-apocrypha', 'fate-hf-1', 'fate-hf-2', 'fate-fgo-babylonia', 'fate-hf-3'],
                    chronological: ['fate-zero', 'fate-ubw-0', 'fate-ubw', 'fate-hf-1', 'fate-hf-2', 'fate-hf-3'],
                    completionist: ['fate-sn-2006', 'fate-ubw-0', 'fate-ubw', 'fate-hf-1', 'fate-hf-2', 'fate-hf-3', 'fate-zero', 'fate-apocrypha', 'fate-fgo-babylonia'],
                    alternative: ['fate-zero', 'fate-ubw-0', 'fate-ubw', 'fate-hf-1', 'fate-hf-2', 'fate-hf-3']
                }
            },
            {
                id: 'fr-monogatari',
                name: 'Monogatari Series',
                alternativeNames: ['Monogatari', 'Bakemonogatari'],
                description: 'Koyomi Araragi encounters supernatural oddities across a stylish, intentionally non-linear supernatural mystery saga.',
                adaptationStatus: 'incomplete_adaptation',
                adaptationNotes: 'Light novel adaptations ongoing with Off & Monster Season.',
                accent: '#a855f7',
                secondary: '#ec4899',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'mono-bake', title: 'Bakemonogatari', romaji: 'Bakemonogatari', japanese: '化物語', year: 2009, format: 'TV Series', episodes: 15, role: 'essential', note: 'Primary entry point.' },
                    { key: 'mono-nise', title: 'Nisemonogatari', romaji: 'Nisemonogatari', japanese: '偽物語', year: 2012, format: 'TV Series', episodes: 11, role: 'essential' },
                    { key: 'mono-neko-kuro', title: 'Nekomonogatari: Black', romaji: 'Nekomonogatari (Kuro)', japanese: '猫物語（黒）', year: 2012, format: 'Special', episodes: 4, role: 'essential' },
                    { key: 'mono-ss', title: 'Monogatari Series: Second Season', romaji: 'Monogatari Series: Second Season', year: 2013, format: 'TV Series', episodes: 26, role: 'essential' },
                    { key: 'mono-hana', title: 'Hanamonogatari', romaji: 'Hanamonogatari', year: 2014, format: 'Special', episodes: 5, role: 'essential' },
                    { key: 'mono-tsuki', title: 'Tsukimonogatari', romaji: 'Tsukimonogatari', year: 2014, format: 'Special', episodes: 4, role: 'essential' },
                    { key: 'mono-owari', title: 'Owarimonogatari', romaji: 'Owarimonogatari', year: 2015, format: 'TV Series', episodes: 12, role: 'essential' },
                    { key: 'mono-koyo', title: 'Koyomimonogatari', romaji: 'Koyomimonogatari', year: 2016, format: 'ONA', episodes: 12, role: 'essential', note: 'Important bridge before Owarimonogatari S2.' },
                    { key: 'mono-kizu', title: 'Kizumonogatari', romaji: 'Kizumonogatari', japanese: '傷物語', aliases: ['kizumonogatari i tekketsu hen'], year: 2016, format: 'Movie', episodes: 3, role: 'essential', relation: 'Prequel', note: 'Film trilogy prequel; light novel order puts it right after Bakemonogatari.' },
                    { key: 'mono-owari-2', title: 'Owarimonogatari Second Season', romaji: 'Owarimonogatari (Ge)', year: 2017, format: 'Season', episodes: 7, role: 'essential' },
                    { key: 'mono-zoku', title: 'Zoku Owarimonogatari', romaji: 'Zoku Owarimonogatari', year: 2018, format: 'Special', episodes: 6, role: 'essential' },
                    { key: 'mono-off', title: 'Monogatari Series: Off & Monster Season', romaji: 'Monogatari Series: Off & Monster Season', year: 2024, format: 'ONA', episodes: 14, role: 'essential', relation: 'Sequel' }
                ],
                orders: {
                    recommended: ['mono-bake', 'mono-kizu', 'mono-nise', 'mono-neko-kuro', 'mono-ss', 'mono-hana', 'mono-tsuki', 'mono-owari', 'mono-koyo', 'mono-owari-2', 'mono-zoku', 'mono-off'],
                    release: ['mono-bake', 'mono-nise', 'mono-neko-kuro', 'mono-ss', 'mono-hana', 'mono-tsuki', 'mono-owari', 'mono-koyo', 'mono-kizu', 'mono-owari-2', 'mono-zoku', 'mono-off'],
                    chronological: ['mono-kizu', 'mono-neko-kuro', 'mono-bake', 'mono-nise', 'mono-ss', 'mono-owari', 'mono-koyo', 'mono-tsuki', 'mono-owari-2', 'mono-zoku', 'mono-hana', 'mono-off']
                }
            },
            {
                id: 'fr-gundam-uc',
                name: 'Mobile Suit Gundam (Universal Century)',
                alternativeNames: ['Gundam', 'Gundam UC', 'Universal Century'],
                description: 'The landmark mecha saga chronicling the Earth Federation and Principality of Zeon across decades of Universal Century history.',
                adaptationStatus: 'anime_original',
                adaptationNotes: 'Original flagship timeline with ongoing theatrical entries.',
                accent: '#3b82f6',
                secondary: '#ef4444',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'gundam-0079', title: 'Mobile Suit Gundam', romaji: 'Kidou Senshi Gundam', japanese: '機動戦士ガンダム', aliases: ['gundam 0079'], year: 1979, format: 'TV Series', episodes: 43, role: 'essential', note: 'Original foundation series.' },
                    { key: 'gundam-zeta', title: 'Mobile Suit Zeta Gundam', romaji: 'Kidou Senshi Zeta Gundam', year: 1985, format: 'TV Series', episodes: 50, role: 'essential', relation: 'Sequel' },
                    { key: 'gundam-zz', title: 'Mobile Suit Gundam ZZ', romaji: 'Kidou Senshi Gundam ZZ', year: 1986, format: 'TV Series', episodes: 47, role: 'essential', relation: 'Sequel' },
                    { key: 'gundam-cca', title: 'Mobile Suit Gundam: Char\'s Counterattack', romaji: 'Kidou Senshi Gundam: Gyakushuu no Char', year: 1988, format: 'Movie', episodes: 1, role: 'essential', relation: 'Sequel', note: 'Culmination of Amuro vs. Char.' },
                    { key: 'gundam-0080', title: 'Mobile Suit Gundam 0080: War in the Pocket', romaji: 'Kidou Senshi Gundam 0080: Pocket no Naka no Sensou', year: 1989, format: 'OVA', episodes: 6, role: 'side_story', note: 'Self-contained One Year War drama.' },
                    { key: 'gundam-0083', title: 'Mobile Suit Gundam 0083: Stardust Memory', romaji: 'Kidou Senshi Gundam 0083: Stardust Memory', year: 1991, format: 'OVA', episodes: 13, role: 'side_story', note: 'Bridge story set between 0079 and Zeta.' },
                    { key: 'gundam-08th', title: 'Mobile Suit Gundam: The 08th MS Team', romaji: 'Kidou Senshi Gundam: Dai 08 MS Shoutai', year: 1996, format: 'OVA', episodes: 12, role: 'side_story', note: 'Grounded One Year War squad story.' },
                    { key: 'gundam-unicorn', title: 'Mobile Suit Gundam Unicorn', romaji: 'Kidou Senshi Gundam UC', year: 2010, format: 'OVA', episodes: 7, role: 'essential', relation: 'Sequel' },
                    { key: 'gundam-origin', title: 'Mobile Suit Gundam: The Origin', romaji: 'Kidou Senshi Gundam: The Origin', year: 2015, format: 'OVA', episodes: 6, role: 'optional', relation: 'Prequel', note: 'Expanded prequel focusing on Char Aznable.' },
                    { key: 'gundam-nt', title: 'Mobile Suit Gundam Narrative', romaji: 'Kidou Senshi Gundam NT', year: 2018, format: 'Movie', episodes: 1, role: 'optional', relation: 'Sequel' },
                    { key: 'gundam-hathaway', title: 'Mobile Suit Gundam: Hathaway', romaji: 'Kidou Senshi Gundam: Senkou no Hathaway', year: 2021, format: 'Movie', episodes: 1, role: 'essential', relation: 'Sequel' },
                    { key: 'gundam-f91', title: 'Mobile Suit Gundam F91', romaji: 'Kidou Senshi Gundam F91', year: 1991, format: 'Movie', episodes: 1, role: 'optional' },
                    { key: 'gundam-victory', title: 'Mobile Suit Victory Gundam', romaji: 'Kidou Senshi V Gundam', year: 1993, format: 'TV Series', episodes: 51, role: 'optional' }
                ],
                orders: {
                    recommended: ['gundam-0079', 'gundam-zeta', 'gundam-zz', 'gundam-cca', 'gundam-unicorn', 'gundam-hathaway'],
                    release: ['gundam-0079', 'gundam-zeta', 'gundam-zz', 'gundam-cca', 'gundam-0080', 'gundam-f91', 'gundam-0083', 'gundam-victory', 'gundam-08th', 'gundam-unicorn', 'gundam-origin', 'gundam-nt', 'gundam-hathaway'],
                    chronological: ['gundam-origin', 'gundam-0079', 'gundam-08th', 'gundam-0080', 'gundam-0083', 'gundam-zeta', 'gundam-zz', 'gundam-cca', 'gundam-unicorn', 'gundam-nt', 'gundam-hathaway', 'gundam-f91', 'gundam-victory'],
                    completionist: ['gundam-0079', 'gundam-08th', 'gundam-0080', 'gundam-0083', 'gundam-zeta', 'gundam-zz', 'gundam-cca', 'gundam-unicorn', 'gundam-nt', 'gundam-hathaway', 'gundam-origin', 'gundam-f91', 'gundam-victory']
                }
            },
            {
                id: 'fr-jojo',
                name: 'JoJo\'s Bizarre Adventure',
                alternativeNames: ['JoJo', 'JJBA', 'JoJo no Kimyou na Bouken'],
                description: 'Generations of the Joestar family confront vampires, Pillar Men, and Stand users across bizarre global adventures.',
                adaptationStatus: 'manga_ongoing',
                adaptationNotes: 'Parts 1–6 fully adapted in anime.',
                accent: '#d946ef',
                secondary: '#f59e0b',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'jojo-p12', title: 'JoJo\'s Bizarre Adventure (2012)', romaji: 'JoJo no Kimyou na Bouken (TV)', japanese: 'ジョジョの奇妙な冒険', aliases: ['phantom blood', 'battle tendency'], year: 2012, format: 'TV Series', episodes: 26, role: 'essential', note: 'Covers Parts 1 & 2.' },
                    { key: 'jojo-p3-1', title: 'JoJo\'s Bizarre Adventure: Stardust Crusaders', romaji: 'JoJo no Kimyou na Bouken: Stardust Crusaders', year: 2014, format: 'Season', episodes: 24, role: 'essential', relation: 'Sequel' },
                    { key: 'jojo-p3-2', title: 'JoJo\'s Bizarre Adventure: Stardust Crusaders - Battle in Egypt', romaji: 'JoJo no Kimyou na Bouken: Stardust Crusaders - Egypt-hen', year: 2015, format: 'Season', episodes: 24, role: 'essential', relation: 'Sequel' },
                    { key: 'jojo-p4', title: 'JoJo\'s Bizarre Adventure: Diamond Is Unbreakable', romaji: 'JoJo no Kimyou na Bouken: Diamond wa Kudakenai', year: 2016, format: 'Season', episodes: 39, role: 'essential', relation: 'Sequel' },
                    { key: 'jojo-rohan', title: 'Thus Spoke Kishibe Rohan', romaji: 'Kishibe Rohan wa Ugokanai', year: 2017, format: 'OVA', episodes: 4, role: 'side_story', note: 'Side stories starring Rohan; watch anytime after Part 4.' },
                    { key: 'jojo-p5', title: 'JoJo\'s Bizarre Adventure: Golden Wind', romaji: 'JoJo no Kimyou na Bouken: Ougon no Kaze', year: 2018, format: 'Season', episodes: 39, role: 'essential', relation: 'Sequel' },
                    { key: 'jojo-p6', title: 'JoJo\'s Bizarre Adventure: Stone Ocean', romaji: 'JoJo no Kimyou na Bouken: Stone Ocean', year: 2021, format: 'ONA', episodes: 38, role: 'essential', relation: 'Sequel' }
                ],
                orders: {
                    recommended: ['jojo-p12', 'jojo-p3-1', 'jojo-p3-2', 'jojo-p4', 'jojo-p5', 'jojo-p6'],
                    release: ['jojo-p12', 'jojo-p3-1', 'jojo-p3-2', 'jojo-p4', 'jojo-rohan', 'jojo-p5', 'jojo-p6'],
                    completionist: ['jojo-p12', 'jojo-p3-1', 'jojo-p3-2', 'jojo-p4', 'jojo-rohan', 'jojo-p5', 'jojo-p6']
                }
            },
            {
                id: 'fr-sao',
                name: 'Sword Art Online',
                alternativeNames: ['SAO', 'Sword Art Online Franchise'],
                description: 'Kirito and Asuna battle inside virtual reality worlds from the deadly Aincrad death game to the AI realm of Underworld.',
                adaptationStatus: 'incomplete_adaptation',
                adaptationNotes: 'Light novel Unital Ring arc not yet adapted.',
                accent: '#06b6d4',
                secondary: '#3b82f6',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'sao-s1', title: 'Sword Art Online', romaji: 'Sword Art Online', japanese: 'ソードアート・オンライン', aliases: ['sao season 1'], year: 2012, format: 'TV Series', episodes: 25, role: 'essential' },
                    { key: 'sao-extra', title: 'Sword Art Online: Extra Edition', romaji: 'Sword Art Online: Extra Edition', year: 2013, format: 'Recap Movie', episodes: 1, role: 'recap', note: 'Recap special with a short original quest.' },
                    { key: 'sao-s2', title: 'Sword Art Online II', romaji: 'Sword Art Online II', year: 2014, format: 'Season', episodes: 24, role: 'essential', relation: 'Sequel' },
                    { key: 'sao-os', title: 'Sword Art Online the Movie: Ordinal Scale', romaji: 'Sword Art Online Movie: Ordinal Scale', year: 2017, format: 'Movie', episodes: 1, role: 'essential', relation: 'Sequel', note: 'Canon movie bridging Season 2 and Alicization.' },
                    { key: 'sao-ggo', title: 'Sword Art Online Alternative: Gun Gale Online', romaji: 'Sword Art Online Alternative: Gun Gale Online', year: 2018, format: 'Spin-off', episodes: 12, role: 'side_story', note: 'Standalone spin-off set in GGO.' },
                    { key: 'sao-alicization', title: 'Sword Art Online: Alicization', romaji: 'Sword Art Online: Alicization', year: 2018, format: 'Season', episodes: 24, role: 'essential', relation: 'Sequel' },
                    { key: 'sao-wou', title: 'Sword Art Online: Alicization - War of Underworld', romaji: 'Sword Art Online: Alicization - War of Underworld', year: 2019, format: 'Season', episodes: 23, role: 'essential', relation: 'Sequel' },
                    { key: 'sao-prog-1', title: 'Sword Art Online the Movie -Progressive-: Aria of a Starless Night', romaji: 'Sword Art Online: Progressive - Hoshi Naki Yoru no Aria', year: 2021, format: 'Movie', episodes: 1, role: 'optional', note: 'Expanded early Aincrad floor retelling.' },
                    { key: 'sao-prog-2', title: 'Sword Art Online the Movie -Progressive-: Scherzo of Deep Night', romaji: 'Sword Art Online: Progressive - Kuraki Yuuyami no Scherzo', year: 2022, format: 'Movie', episodes: 1, role: 'optional' }
                ],
                orders: {
                    recommended: ['sao-s1', 'sao-s2', 'sao-os', 'sao-alicization', 'sao-wou'],
                    release: ['sao-s1', 'sao-extra', 'sao-s2', 'sao-os', 'sao-ggo', 'sao-alicization', 'sao-wou', 'sao-prog-1', 'sao-prog-2'],
                    completionist: ['sao-s1', 'sao-prog-1', 'sao-prog-2', 'sao-extra', 'sao-s2', 'sao-ggo', 'sao-os', 'sao-alicization', 'sao-wou']
                }
            },
            {
                id: 'fr-demon-slayer',
                name: 'Demon Slayer',
                alternativeNames: ['Kimetsu no Yaiba', 'KnY'],
                description: 'Tanjiro Kamado joins the Demon Slayer Corps to avenge his family and turn his demon sister Nezuko back into a human.',
                adaptationStatus: 'incomplete_adaptation',
                adaptationNotes: 'Infinity Castle finale adapted as theatrical trilogy.',
                accent: '#10b981',
                secondary: '#0f172a',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'ds-s1', title: 'Demon Slayer: Kimetsu no Yaiba', romaji: 'Kimetsu no Yaiba', japanese: '鬼滅の刃', aliases: ['demon slayer season 1'], year: 2019, format: 'TV Series', episodes: 26, role: 'essential' },
                    { key: 'ds-mugen-movie', title: 'Demon Slayer: Mugen Train Movie', romaji: 'Kimetsu no Yaiba Movie: Mugen Ressha-hen', year: 2020, format: 'Movie', episodes: 1, role: 'optional', note: 'Same arc as the 7-episode Mugen Train TV version.' },
                    { key: 'ds-mugen-tv', title: 'Demon Slayer: Mugen Train Arc', romaji: 'Kimetsu no Yaiba: Mugen Ressha-hen', year: 2021, format: 'Season', episodes: 7, role: 'essential', note: 'Includes an extra original Episode 1 before the movie arc.' },
                    { key: 'ds-s2', title: 'Demon Slayer: Entertainment District Arc', romaji: 'Kimetsu no Yaiba: Yuukaku-hen', year: 2021, format: 'Season', episodes: 11, role: 'essential', relation: 'Sequel' },
                    { key: 'ds-s3', title: 'Demon Slayer: Swordsmith Village Arc', romaji: 'Kimetsu no Yaiba: Katanakaji no Sato-hen', year: 2023, format: 'Season', episodes: 11, role: 'essential', relation: 'Sequel' },
                    { key: 'ds-s4', title: 'Demon Slayer: Hashira Training Arc', romaji: 'Kimetsu no Yaiba: Hashira Geiko-hen', year: 2024, format: 'Season', episodes: 8, role: 'essential', relation: 'Sequel' }
                ],
                orders: {
                    recommended: ['ds-s1', 'ds-mugen-tv', 'ds-s2', 'ds-s3', 'ds-s4'],
                    release: ['ds-s1', 'ds-mugen-movie', 'ds-mugen-tv', 'ds-s2', 'ds-s3', 'ds-s4'],
                    alternative: ['ds-s1', 'ds-mugen-movie', 'ds-s2', 'ds-s3', 'ds-s4']
                }
            },
            {
                id: 'fr-jjk',
                name: 'Jujutsu Kaisen',
                alternativeNames: ['JJK', 'Sorcery Fight'],
                description: 'Yuji Itadori becomes the vessel for Ryomen Sukuna and joins Tokyo Jujutsu High to exorcise Cursed Spirits.',
                adaptationStatus: 'incomplete_adaptation',
                adaptationNotes: 'Culling Game arc announced following Season 2.',
                accent: '#ef4444',
                secondary: '#6366f1',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'jjk-s1', title: 'Jujutsu Kaisen', romaji: 'Jujutsu Kaisen', japanese: '呪術廻戦', aliases: ['jujutsu kaisen season 1'], year: 2020, format: 'TV Series', episodes: 24, role: 'essential' },
                    { key: 'jjk-0', title: 'Jujutsu Kaisen 0', romaji: 'Jujutsu Kaisen 0 Movie', japanese: '劇場版 呪術廻戦 0', year: 2021, format: 'Movie', episodes: 1, role: 'essential', relation: 'Prequel', note: 'Yuta Okkotsu prequel; watch before Season 2.' },
                    { key: 'jjk-s2', title: 'Jujutsu Kaisen Season 2', romaji: 'Jujutsu Kaisen 2nd Season', year: 2023, format: 'Season', episodes: 23, role: 'essential', relation: 'Sequel', note: 'Hidden Inventory & Shibuya Incident arcs.' }
                ],
                orders: {
                    recommended: ['jjk-s1', 'jjk-0', 'jjk-s2'],
                    release: ['jjk-s1', 'jjk-0', 'jjk-s2'],
                    chronological: ['jjk-0', 'jjk-s1', 'jjk-s2']
                }
            },
            {
                id: 'fr-mha',
                name: 'My Hero Academia',
                alternativeNames: ['Boku no Hero Academia', 'BnHA', 'MHA'],
                description: 'Quirkless Izuku Midoriya inherits One For All and trains at U.A. High School to become the greatest hero.',
                adaptationStatus: 'incomplete_adaptation',
                adaptationNotes: 'Manga finished; final anime season following Season 7.',
                accent: '#22c55e',
                secondary: '#eab308',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'mha-s1', title: 'My Hero Academia', romaji: 'Boku no Hero Academia', japanese: '僕のヒーローアカデミア', aliases: ['my hero academia season 1'], year: 2016, format: 'TV Series', episodes: 13, role: 'essential' },
                    { key: 'mha-s2', title: 'My Hero Academia Season 2', romaji: 'Boku no Hero Academia 2nd Season', year: 2017, format: 'Season', episodes: 25, role: 'essential', relation: 'Sequel' },
                    { key: 'mha-s3', title: 'My Hero Academia Season 3', romaji: 'Boku no Hero Academia 3rd Season', year: 2018, format: 'Season', episodes: 25, role: 'essential', relation: 'Sequel' },
                    { key: 'mha-m1', title: 'My Hero Academia: Two Heroes', romaji: 'Boku no Hero Academia the Movie 1: Futari no Hero', year: 2018, format: 'Movie', episodes: 1, role: 'optional', note: 'Set between Season 2 and Season 3.' },
                    { key: 'mha-s4', title: 'My Hero Academia Season 4', romaji: 'Boku no Hero Academia 4th Season', year: 2019, format: 'Season', episodes: 25, role: 'essential', relation: 'Sequel' },
                    { key: 'mha-m2', title: 'My Hero Academia: Heroes Rising', romaji: 'Boku no Hero Academia the Movie 2: Heroes:Rising', year: 2019, format: 'Movie', episodes: 1, role: 'optional', note: 'Best watched during/after Season 4 or Season 5.' },
                    { key: 'mha-s5', title: 'My Hero Academia Season 5', romaji: 'Boku no Hero Academia 5th Season', year: 2021, format: 'Season', episodes: 25, role: 'essential', relation: 'Sequel' },
                    { key: 'mha-m3', title: 'My Hero Academia: World Heroes\' Mission', romaji: 'Boku no Hero Academia the Movie 3: World Heroes\' Mission', year: 2021, format: 'Movie', episodes: 1, role: 'optional' },
                    { key: 'mha-s6', title: 'My Hero Academia Season 6', romaji: 'Boku no Hero Academia 6th Season', year: 2022, format: 'Season', episodes: 25, role: 'essential', relation: 'Sequel' },
                    { key: 'mha-s7', title: 'My Hero Academia Season 7', romaji: 'Boku no Hero Academia 7th Season', year: 2024, format: 'Season', episodes: 21, role: 'essential', relation: 'Sequel' }
                ],
                orders: {
                    recommended: ['mha-s1', 'mha-s2', 'mha-s3', 'mha-s4', 'mha-s5', 'mha-s6', 'mha-s7'],
                    release: ['mha-s1', 'mha-s2', 'mha-s3', 'mha-m1', 'mha-s4', 'mha-m2', 'mha-s5', 'mha-m3', 'mha-s6', 'mha-s7'],
                    completionist: ['mha-s1', 'mha-s2', 'mha-m1', 'mha-s3', 'mha-s4', 'mha-m2', 'mha-s5', 'mha-m3', 'mha-s6', 'mha-s7']
                }
            },
            {
                id: 'fr-re-zero',
                name: 'Re:Zero',
                alternativeNames: ['Re:Zero - Starting Life in Another World', 'ReZero'],
                description: 'Subaru Natsuki is summoned to a fantasy world with one haunting ability: Return by Death.',
                adaptationStatus: 'incomplete_adaptation',
                adaptationNotes: 'Light novel series ongoing.',
                accent: '#6366f1',
                secondary: '#f43f5e',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'rz-s1', title: 'Re:ZERO -Starting Life in Another World-', romaji: 'Re:Zero kara Hajimeru Isekai Seikatsu', japanese: 'Re:ゼロから始める異世界生活', aliases: ['re zero season 1'], year: 2016, format: 'TV Series', episodes: 25, role: 'essential' },
                    { key: 'rz-ova1', title: 'Re:ZERO - Memory Snow', romaji: 'Re:Zero kara Hajimeru Isekai Seikatsu: Memory Snow', year: 2018, format: 'OVA', episodes: 1, role: 'side_story', note: 'Lighthearted interlude set after Episode 11.' },
                    { key: 'rz-ova2', title: 'Re:ZERO - The Frozen Bond', romaji: 'Re:Zero kara Hajimeru Isekai Seikatsu: Hyouketsu no Kizuna', year: 2019, format: 'OVA', episodes: 1, role: 'side_story', relation: 'Prequel', note: 'Emilia prequel story; recommended before Season 2.' },
                    { key: 'rz-s2-1', title: 'Re:ZERO -Starting Life in Another World- Season 2', romaji: 'Re:Zero kara Hajimeru Isekai Seikatsu 2nd Season', year: 2020, format: 'Season', episodes: 13, role: 'essential', relation: 'Sequel' },
                    { key: 'rz-s2-2', title: 'Re:ZERO -Starting Life in Another World- Season 2 Part 2', romaji: 'Re:Zero kara Hajimeru Isekai Seikatsu 2nd Season Part 2', year: 2021, format: 'Season', episodes: 12, role: 'essential', relation: 'Sequel' },
                    { key: 'rz-s3', title: 'Re:ZERO -Starting Life in Another World- Season 3', romaji: 'Re:Zero kara Hajimeru Isekai Seikatsu 3rd Season', year: 2024, format: 'Season', episodes: 16, role: 'essential', relation: 'Sequel' }
                ],
                orders: {
                    recommended: ['rz-s1', 'rz-ova1', 'rz-ova2', 'rz-s2-1', 'rz-s2-2', 'rz-s3'],
                    release: ['rz-s1', 'rz-ova1', 'rz-ova2', 'rz-s2-1', 'rz-s2-2', 'rz-s3'],
                    chronological: ['rz-ova2', 'rz-s1', 'rz-ova1', 'rz-s2-1', 'rz-s2-2', 'rz-s3']
                }
            },
            {
                id: 'fr-evangelion',
                name: 'Neon Genesis Evangelion',
                alternativeNames: ['Evangelion', 'NGE', 'Rebuild of Evangelion'],
                description: 'Teen pilots operate bio-mechanical Evangelion units to defend Tokyo-3 from Angels while confronting psychological turmoil.',
                adaptationStatus: 'anime_original',
                adaptationNotes: 'Classic 1995 TV + EoE timeline and separate Rebuild film tetralogy.',
                accent: '#a855f7',
                secondary: '#22c55e',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'eva-tv', title: 'Neon Genesis Evangelion', romaji: 'Shin Seiki Evangelion', japanese: '新世紀エヴァンゲリオン', year: 1995, format: 'TV Series', episodes: 26, role: 'essential' },
                    { key: 'eva-death', title: 'Evangelion: Death (True)²', romaji: 'Shin Seiki Evangelion Gekijouban: Shi to Shinsei', year: 1997, format: 'Recap Movie', episodes: 1, role: 'recap', note: 'Recap of TV episodes 1–24.' },
                    { key: 'eva-eoe', title: 'The End of Evangelion', romaji: 'Shin Seiki Evangelion Movie: Air / Magokoro wo, Kimi ni', japanese: '新世紀エヴァンゲリオン劇場版 Air/まごころを、君に', year: 1997, format: 'Movie', episodes: 1, role: 'essential', relation: 'Sequel', note: 'Definitive conclusion to the original TV series.' },
                    { key: 'eva-1', title: 'Evangelion: 1.11 You Are (Not) Alone', romaji: 'Evangelion: 1.0 You Are (Not) Alone', year: 2007, format: 'Movie', episodes: 1, role: 'optional', note: 'Rebuild tetralogy film 1 (alternate continuity).' },
                    { key: 'eva-2', title: 'Evangelion: 2.22 You Can (Not) Advance', romaji: 'Evangelion: 2.0 You Can (Not) Advance', year: 2009, format: 'Movie', episodes: 1, role: 'optional' },
                    { key: 'eva-3', title: 'Evangelion: 3.33 You Can (Not) Redo', romaji: 'Evangelion: 3.0 You Can (Not) Redo', year: 2012, format: 'Movie', episodes: 1, role: 'optional' },
                    { key: 'eva-4', title: 'Evangelion: 3.0+1.0 Thrice Upon a Time', romaji: 'Shin Evangelion Gekijouban', year: 2021, format: 'Movie', episodes: 1, role: 'optional' }
                ],
                orders: {
                    recommended: ['eva-tv', 'eva-eoe', 'eva-1', 'eva-2', 'eva-3', 'eva-4'],
                    release: ['eva-tv', 'eva-death', 'eva-eoe', 'eva-1', 'eva-2', 'eva-3', 'eva-4'],
                    alternative: ['eva-1', 'eva-2', 'eva-3', 'eva-4']
                }
            },
            {
                id: 'fr-fma',
                name: 'Fullmetal Alchemist',
                alternativeNames: ['FMA', 'FMAB', 'Fullmetal Alchemist: Brotherhood', 'Hagane no Renkinjutsushi'],
                description: 'The Elric brothers search for the Philosopher\'s Stone to restore their bodies across two distinct anime adaptations.',
                adaptationStatus: 'complete_adaptation',
                adaptationNotes: 'Brotherhood fully adapts the manga; 2003 takes an original ending.',
                accent: '#f59e0b',
                secondary: '#dc2626',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'fma-2003', title: 'Fullmetal Alchemist', romaji: 'Hagane no Renkinjutsushi', japanese: '鋼の錬金術師', aliases: ['fma 2003'], year: 2003, format: 'TV Series', episodes: 51, role: 'optional', note: 'Original anime adaptation with anime-original second half.' },
                    { key: 'fma-shamballa', title: 'Fullmetal Alchemist: The Conqueror of Shamballa', romaji: 'Hagane no Renkinjutsushi: Shamballa wo Yuku Mono', year: 2005, format: 'Movie', episodes: 1, role: 'optional', relation: 'Sequel', note: 'Direct finale movie for the 2003 anime.' },
                    { key: 'fma-brotherhood', title: 'Fullmetal Alchemist: Brotherhood', romaji: 'Hagane no Renkinjutsushi: Fullmetal Alchemist', japanese: '鋼の錬金術師 FULLMETAL ALCHEMIST', aliases: ['fmab'], year: 2009, format: 'TV Series', episodes: 64, role: 'essential', note: 'Faithful complete adaptation of the original manga.' }
                ],
                orders: {
                    recommended: ['fma-brotherhood'],
                    release: ['fma-2003', 'fma-shamballa', 'fma-brotherhood'],
                    alternative: ['fma-2003', 'fma-shamballa']
                }
            },
            {
                id: 'fr-tokyo-ghoul',
                name: 'Tokyo Ghoul',
                alternativeNames: ['Tokyo Ghoul Series', 'Tokyo Ghoul:re'],
                description: 'Ken Kaneki is thrust into the hidden world of ghouls in Tokyo after a fateful encounter leaves him half-ghoul.',
                adaptationStatus: 'different_ending',
                adaptationNotes: 'Root A diverges from the manga before :re returns to the sequel arc.',
                accent: '#ef4444',
                secondary: '#1e293b',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'tg-s1', title: 'Tokyo Ghoul', romaji: 'Tokyo Ghoul', japanese: '東京喰種トーキョーグール', year: 2014, format: 'TV Series', episodes: 12, role: 'essential' },
                    { key: 'tg-root-a', title: 'Tokyo Ghoul √A', romaji: 'Tokyo Ghoul √A', aliases: ['tokyo ghoul root a', 'tokyo ghoul season 2'], year: 2015, format: 'Season', episodes: 12, role: 'essential', relation: 'Sequel', note: 'Anime-original route for Season 2.' },
                    { key: 'tg-jack', title: 'Tokyo Ghoul: Jack', romaji: 'Tokyo Ghoul: [JACK]', year: 2015, format: 'OVA', episodes: 1, role: 'side_story', relation: 'Prequel' },
                    { key: 'tg-pinto', title: 'Tokyo Ghoul: Pinto', romaji: 'Tokyo Ghoul: [PINTO]', year: 2015, format: 'OVA', episodes: 1, role: 'side_story' },
                    { key: 'tg-re-1', title: 'Tokyo Ghoul:re', romaji: 'Tokyo Ghoul:re', year: 2018, format: 'Season', episodes: 12, role: 'essential', relation: 'Sequel' },
                    { key: 'tg-re-2', title: 'Tokyo Ghoul:re Season 2', romaji: 'Tokyo Ghoul:re 2nd Season', year: 2018, format: 'Season', episodes: 12, role: 'essential', relation: 'Sequel' }
                ],
                orders: {
                    recommended: ['tg-s1', 'tg-root-a', 'tg-re-1', 'tg-re-2'],
                    release: ['tg-s1', 'tg-root-a', 'tg-jack', 'tg-pinto', 'tg-re-1', 'tg-re-2'],
                    completionist: ['tg-s1', 'tg-root-a', 'tg-jack', 'tg-pinto', 'tg-re-1', 'tg-re-2']
                }
            },
            {
                id: 'fr-slime',
                name: 'That Time I Got Reincarnated as a Slime',
                alternativeNames: ['Tensura', 'Tensei Shitara Slime Datta Ken', 'Slime Isekai'],
                description: 'Reincarnated as a powerful slime named Rimuru Tempest, he builds a nation uniting monsters and humans.',
                adaptationStatus: 'incomplete_adaptation',
                adaptationNotes: 'Light novel and manga adaptations ongoing.',
                accent: '#06b6d4',
                secondary: '#3b82f6',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'slime-s1', title: 'That Time I Got Reincarnated as a Slime', romaji: 'Tensei shitara Slime Datta Ken', japanese: '転生したらスライムだった件', year: 2018, format: 'TV Series', episodes: 24, role: 'essential' },
                    { key: 'slime-ova', title: 'That Time I Got Reincarnated as a Slime OVA', romaji: 'Tensei shitara Slime Datta Ken OVA', year: 2019, format: 'OVA', episodes: 5, role: 'side_story' },
                    { key: 'slime-diaries', title: 'The Slime Diaries', romaji: 'Tensura Nikki: Tensei shitara Slime Datta Ken', year: 2021, format: 'Spin-off', episodes: 12, role: 'side_story', note: 'Slice-of-life spin-off between S1 and S2.' },
                    { key: 'slime-s2-1', title: 'That Time I Got Reincarnated as a Slime Season 2', romaji: 'Tensei shitara Slime Datta Ken 2nd Season', year: 2021, format: 'Season', episodes: 12, role: 'essential', relation: 'Sequel' },
                    { key: 'slime-s2-2', title: 'That Time I Got Reincarnated as a Slime Season 2 Part 2', romaji: 'Tensei shitara Slime Datta Ken 2nd Season Part 2', year: 2021, format: 'Season', episodes: 12, role: 'essential', relation: 'Sequel' },
                    { key: 'slime-movie', title: 'That Time I Got Reincarnated as a Slime the Movie: Scarlet Bond', romaji: 'Tensei shitara Slime Datta Ken Movie: Guren no Kizuna-hen', year: 2022, format: 'Movie', episodes: 1, role: 'side_story', note: 'Side story set after Season 2.' },
                    { key: 'slime-s3', title: 'That Time I Got Reincarnated as a Slime Season 3', romaji: 'Tensei shitara Slime Datta Ken 3rd Season', year: 2024, format: 'Season', episodes: 24, role: 'essential', relation: 'Sequel' }
                ],
                orders: {
                    recommended: ['slime-s1', 'slime-s2-1', 'slime-s2-2', 'slime-s3'],
                    release: ['slime-s1', 'slime-ova', 'slime-s2-1', 'slime-diaries', 'slime-s2-2', 'slime-movie', 'slime-s3'],
                    completionist: ['slime-s1', 'slime-ova', 'slime-diaries', 'slime-s2-1', 'slime-s2-2', 'slime-movie', 'slime-s3']
                }
            },
            {
                id: 'fr-seven-deadly-sins',
                name: 'The Seven Deadly Sins',
                alternativeNames: ['Nanatsu no Taizai', '7DS'],
                description: 'A legendary band of knights reunites to save the Kingdom of Liones from corrupt Holy Knights and the Demon Clan.',
                adaptationStatus: 'complete_adaptation',
                adaptationNotes: 'Main series completed with Cursed by Light movie.',
                accent: '#eab308',
                secondary: '#10b981',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'sds-s1', title: 'The Seven Deadly Sins', romaji: 'Nanatsu no Taizai', japanese: '七つの大罪', year: 2014, format: 'TV Series', episodes: 24, role: 'essential' },
                    { key: 'sds-signs', title: 'The Seven Deadly Sins: Signs of Holy War', romaji: 'Nanatsu no Taizai: Seisen no Shirushi', year: 2016, format: 'Special', episodes: 4, role: 'essential', note: 'Bridge mini-series between S1 and S2.' },
                    { key: 'sds-s2', title: 'The Seven Deadly Sins: Revival of the Commandments', romaji: 'Nanatsu no Taizai: Imashime no Fukkatsu', year: 2018, format: 'Season', episodes: 24, role: 'essential', relation: 'Sequel' },
                    { key: 'sds-m1', title: 'The Seven Deadly Sins: Prisoners of the Sky', romaji: 'Nanatsu no Taizai Movie: Tenkuu no Torawarebito', year: 2018, format: 'Movie', episodes: 1, role: 'optional' },
                    { key: 'sds-s3', title: 'The Seven Deadly Sins: Imperial Wrath of the Gods', romaji: 'Nanatsu no Taizai: Kamigami no Gekirin', year: 2019, format: 'Season', episodes: 24, role: 'essential', relation: 'Sequel' },
                    { key: 'sds-s4', title: 'The Seven Deadly Sins: Dragon\'s Judgement', romaji: 'Nanatsu no Taizai: Fundo no Shinpan', year: 2021, format: 'Season', episodes: 24, role: 'essential', relation: 'Sequel' },
                    { key: 'sds-m2', title: 'The Seven Deadly Sins: Cursed by Light', romaji: 'Nanatsu no Taizai Movie: Hikari ni Norowareshi Mono-tachi', year: 2021, format: 'Movie', episodes: 1, role: 'essential', relation: 'Sequel', note: 'Canon epilogue film after Dragon’s Judgement.' },
                    { key: 'sds-grudge', title: 'The Seven Deadly Sins: Grudge of Edinburgh', romaji: 'Nanatsu no Taizai: Ensa no Edinburgh', year: 2022, format: 'Movie', episodes: 2, role: 'side_story', note: 'Two-part film bridging toward Four Knights of the Apocalypse.' }
                ],
                orders: {
                    recommended: ['sds-s1', 'sds-signs', 'sds-s2', 'sds-s3', 'sds-s4', 'sds-m2'],
                    release: ['sds-s1', 'sds-signs', 'sds-s2', 'sds-m1', 'sds-s3', 'sds-s4', 'sds-m2', 'sds-grudge'],
                    completionist: ['sds-s1', 'sds-signs', 'sds-s2', 'sds-m1', 'sds-s3', 'sds-s4', 'sds-m2', 'sds-grudge']
                }
            },
            {
                id: 'fr-fairy-tail',
                name: 'Fairy Tail',
                alternativeNames: ['Fairy Tail Franchise', 'Fairy Tail 100 Years Quest'],
                description: 'Celestial wizard Lucy Heartfilia joins the chaotic Fairy Tail guild alongside Dragon Slayer Natsu Dragneel.',
                adaptationStatus: 'incomplete_adaptation',
                adaptationNotes: 'Original manga finished; 100 Years Quest sequel airing.',
                accent: '#f43f5e',
                secondary: '#f59e0b',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'ft-s1', title: 'Fairy Tail', romaji: 'Fairy Tail', japanese: 'フェアリーテイル', year: 2009, format: 'TV Series', episodes: 175, role: 'essential' },
                    { key: 'ft-m1', title: 'Fairy Tail the Movie: Phoenix Priestess', romaji: 'Fairy Tail Movie 1: Houou no Miko', year: 2012, format: 'Movie', episodes: 1, role: 'optional' },
                    { key: 'ft-s2', title: 'Fairy Tail Series 2', romaji: 'Fairy Tail (2014)', aliases: ['fairy tail 2014'], year: 2014, format: 'Season', episodes: 102, role: 'essential', relation: 'Sequel' },
                    { key: 'ft-m2', title: 'Fairy Tail: Dragon Cry', romaji: 'Fairy Tail Movie 2: Dragon Cry', year: 2017, format: 'Movie', episodes: 1, role: 'optional' },
                    { key: 'ft-s3', title: 'Fairy Tail: Final Series', romaji: 'Fairy Tail: Final Series', aliases: ['fairy tail final season'], year: 2018, format: 'Season', episodes: 51, role: 'essential', relation: 'Sequel' },
                    { key: 'ft-100yq', title: 'Fairy Tail: 100 Years Quest', romaji: 'Fairy Tail: 100-nen Quest', year: 2024, format: 'Season', episodes: 25, role: 'essential', relation: 'Sequel' }
                ],
                orders: {
                    recommended: ['ft-s1', 'ft-s2', 'ft-s3', 'ft-100yq'],
                    release: ['ft-s1', 'ft-m1', 'ft-s2', 'ft-m2', 'ft-s3', 'ft-100yq'],
                    completionist: ['ft-s1', 'ft-m1', 'ft-s2', 'ft-m2', 'ft-s3', 'ft-100yq']
                }
            },
            {
                id: 'fr-black-clover',
                name: 'Black Clover',
                alternativeNames: ['Black Clover Series'],
                description: 'Born without magic in a world where magic is everything, Asta aims to become the Wizard King.',
                adaptationStatus: 'incomplete_adaptation',
                adaptationNotes: 'TV run paused at Episode 170; manga continues.',
                accent: '#94a3b8',
                secondary: '#10b981',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'bc-tv', title: 'Black Clover', romaji: 'Black Clover', japanese: 'ブラッククローバー', year: 2017, format: 'TV Series', episodes: 170, role: 'essential' },
                    { key: 'bc-movie', title: 'Black Clover: Sword of the Wizard King', romaji: 'Black Clover: Mahou Tei no Ken', year: 2023, format: 'Movie', episodes: 1, role: 'side_story', note: 'Best watched after Episode 157 or after the TV series.' }
                ],
                orders: {
                    recommended: ['bc-tv', 'bc-movie'],
                    release: ['bc-tv', 'bc-movie']
                }
            },
            {
                id: 'fr-detective-conan',
                name: 'Detective Conan',
                alternativeNames: ['Case Closed', 'Meitantei Conan'],
                description: 'Teen detective Shinichi Kudo is shrunk into a child’s body and solves cases while hunting the Black Organization.',
                adaptationStatus: 'manga_ongoing',
                adaptationNotes: 'Long-running ongoing mystery series.',
                accent: '#2563eb',
                secondary: '#ef4444',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'dc-tv', title: 'Detective Conan', romaji: 'Meitantei Conan', japanese: '名探偵コナン', aliases: ['case closed'], year: 1996, format: 'TV Series', episodes: 0, role: 'essential', note: 'Watch sequentially; annual movies are standalone side stories.' },
                    { key: 'dc-ep-one', title: 'Detective Conan: Episode One - The Great Detective Turned Small', romaji: 'Meitantei Conan: Episode One - Chiisaku Natta Meitantei', year: 2016, format: 'Special', episodes: 1, role: 'optional', note: 'Expanded retelling of Episode 1.' },
                    { key: 'dc-zero', title: 'Detective Conan: Zero\'s Tea Time', romaji: 'Meitantei Conan: Zero no Tea Time', year: 2022, format: 'Spin-off', episodes: 6, role: 'side_story' }
                ],
                orders: {
                    recommended: ['dc-tv'],
                    release: ['dc-tv', 'dc-ep-one', 'dc-zero']
                }
            },
            {
                id: 'fr-gintama',
                name: 'Gintama',
                alternativeNames: ['Gintama Series', 'Gin Tama'],
                description: 'Samurai Gintoki Sakata runs an odd-jobs shop in an alien-occupied Edo full of parody, comedy, and explosive action.',
                adaptationStatus: 'complete_adaptation',
                adaptationNotes: 'Fully adapted through Gintama: The Very Final.',
                accent: '#38bdf8',
                secondary: '#f1f5f9',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'gt-1', title: 'Gintama', romaji: 'Gintama', japanese: '銀魂', year: 2006, format: 'TV Series', episodes: 201, role: 'essential', note: 'Episodes 1–2 are a celebratory special; story kicks off at Episode 3.' },
                    { key: 'gt-benizakura', title: 'Gintama: The Movie (Benizakura Chapter)', romaji: 'Gintama Movie 1: Shinyaku Benizakura-hen', year: 2010, format: 'Recap Movie', episodes: 1, role: 'recap', note: 'Remake of episodes 58–61.' },
                    { key: 'gt-2', title: 'Gintama\'', romaji: 'Gintama\'', aliases: ['gintama season 2', 'gintama 2011'], year: 2011, format: 'Season', episodes: 51, role: 'essential', relation: 'Sequel' },
                    { key: 'gt-enchousen', title: 'Gintama\': Enchousen', romaji: 'Gintama\': Enchousen', year: 2012, format: 'Season', episodes: 13, role: 'essential', relation: 'Sequel' },
                    { key: 'gt-yorozuya', title: 'Gintama: The Movie: The Final Chapter - Be Forever Yorozuya', romaji: 'Gintama Movie 2: Kanketsu-hen - Yorozuya yo Eien Nare', year: 2013, format: 'Movie', episodes: 1, role: 'optional' },
                    { key: 'gt-3', title: 'Gintama°', romaji: 'Gintama°', aliases: ['gintama 2015'], year: 2015, format: 'Season', episodes: 51, role: 'essential', relation: 'Sequel' },
                    { key: 'gt-4', title: 'Gintama.', romaji: 'Gintama.', aliases: ['gintama 2017'], year: 2017, format: 'Season', episodes: 12, role: 'essential', relation: 'Sequel' },
                    { key: 'gt-porori', title: 'Gintama. Slip Arc', romaji: 'Gintama. Porori-hen', year: 2017, format: 'Season', episodes: 13, role: 'side_story', note: 'Adapts earlier comedic arcs skipped prior to Silver Soul.' },
                    { key: 'gt-ss', title: 'Gintama. Silver Soul Arc', romaji: 'Gintama. Shirogane no Tamashii-hen', year: 2018, format: 'Season', episodes: 26, role: 'essential', relation: 'Sequel' },
                    { key: 'gt-semi', title: 'Gintama: The Semi-Final', romaji: 'Gintama: The Semi-Final', year: 2021, format: 'Special', episodes: 2, role: 'essential', relation: 'Sequel' },
                    { key: 'gt-final', title: 'Gintama: The Very Final', romaji: 'Gintama: The Final', year: 2021, format: 'Movie', episodes: 1, role: 'essential', relation: 'Sequel', note: 'True finale of the anime.' }
                ],
                orders: {
                    recommended: ['gt-1', 'gt-2', 'gt-enchousen', 'gt-3', 'gt-4', 'gt-porori', 'gt-ss', 'gt-semi', 'gt-final'],
                    release: ['gt-1', 'gt-benizakura', 'gt-2', 'gt-enchousen', 'gt-yorozuya', 'gt-3', 'gt-4', 'gt-porori', 'gt-ss', 'gt-semi', 'gt-final'],
                    completionist: ['gt-1', 'gt-benizakura', 'gt-2', 'gt-enchousen', 'gt-yorozuya', 'gt-3', 'gt-4', 'gt-porori', 'gt-ss', 'gt-semi', 'gt-final']
                }
            },
            {
                id: 'fr-frieren',
                name: 'Frieren: Beyond Journey\'s End',
                alternativeNames: ['Sousou no Frieren', 'Frieren'],
                description: 'After defeating the Demon King, elven mage Frieren embarks on a quiet journey to understand human mortality and memory.',
                adaptationStatus: 'manga_ongoing',
                adaptationNotes: 'Season 2 announced following acclaimed Season 1.',
                accent: '#a7f3d0',
                secondary: '#6366f1',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'frieren-s1', title: 'Frieren: Beyond Journey\'s End', romaji: 'Sousou no Frieren', japanese: '葬送のフリーレン', year: 2023, format: 'TV Series', episodes: 28, role: 'essential' }
                ],
                orders: {
                    recommended: ['frieren-s1'],
                    release: ['frieren-s1']
                }
            },
            {
                id: 'fr-pokemon',
                name: 'Pokémon',
                alternativeNames: ['Pokemon', 'Pocket Monsters'],
                description: 'Follow Ash Ketchum’s journey across regions to become a Pokémon Master, followed by the new era in Pokémon Horizons.',
                adaptationStatus: 'anime_original',
                adaptationNotes: 'Organized by regional generation arc.',
                accent: '#facc15',
                secondary: '#ef4444',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'pk-og', title: 'Pokémon', romaji: 'Pocket Monsters', japanese: 'ポケットモンスター', aliases: ['pokemon indigo league'], year: 1997, format: 'TV Series', episodes: 276, role: 'essential', note: 'Original Kanto, Orange Islands & Johto arcs.' },
                    { key: 'pk-ag', title: 'Pokémon: Advanced Generation', romaji: 'Pocket Monsters: Advanced Generation', year: 2002, format: 'Season', episodes: 192, role: 'essential' },
                    { key: 'pk-dp', title: 'Pokémon: Diamond and Pearl', romaji: 'Pocket Monsters: Diamond & Pearl', year: 2006, format: 'Season', episodes: 191, role: 'essential' },
                    { key: 'pk-bw', title: 'Pokémon: Best Wishes!', romaji: 'Pocket Monsters: Best Wishes!', aliases: ['pokemon black and white'], year: 2010, format: 'Season', episodes: 142, role: 'essential' },
                    { key: 'pk-xy', title: 'Pokémon XY', romaji: 'Pocket Monsters XY', year: 2013, format: 'Season', episodes: 140, role: 'essential' },
                    { key: 'pk-sm', title: 'Pokémon Sun & Moon', romaji: 'Pocket Monsters Sun & Moon', year: 2016, format: 'Season', episodes: 146, role: 'essential' },
                    { key: 'pk-journeys', title: 'Pokémon Journeys', romaji: 'Pocket Monsters (2019)', year: 2019, format: 'Season', episodes: 147, role: 'essential', note: 'Concludes Ash Ketchum’s main saga.' },
                    { key: 'pk-horizons', title: 'Pokémon Horizons', romaji: 'Pocket Monsters (2023)', year: 2023, format: 'Spin-off', episodes: 0, role: 'side_story', note: 'New protagonists Liko and Roy; standalone entry point.' }
                ],
                orders: {
                    recommended: ['pk-og', 'pk-ag', 'pk-dp', 'pk-bw', 'pk-xy', 'pk-sm', 'pk-journeys', 'pk-horizons'],
                    release: ['pk-og', 'pk-ag', 'pk-dp', 'pk-bw', 'pk-xy', 'pk-sm', 'pk-journeys', 'pk-horizons']
                }
            },
            {
                id: 'fr-digimon',
                name: 'Digimon',
                alternativeNames: ['Digital Monsters', 'Digimon Adventure'],
                description: 'Children chosen by destiny partner with Digimon to protect both the Digital World and Earth.',
                adaptationStatus: 'anime_original',
                adaptationNotes: 'Adventure continuity is linked; Tamers/Frontier/etc. are standalone universes.',
                accent: '#38bdf8',
                secondary: '#f97316',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'dg-adv', title: 'Digimon Adventure', romaji: 'Digimon Adventure', japanese: 'デジモンアドベンチャー', year: 1999, format: 'TV Series', episodes: 54, role: 'essential' },
                    { key: 'dg-02', title: 'Digimon Adventure 02', romaji: 'Digimon Adventure 02', year: 2000, format: 'Season', episodes: 50, role: 'essential', relation: 'Sequel' },
                    { key: 'dg-tamers', title: 'Digimon Tamers', romaji: 'Digimon Tamers', year: 2001, format: 'Spin-off', episodes: 51, role: 'side_story', note: 'Standalone alternate universe series.' },
                    { key: 'dg-tri', title: 'Digimon Adventure tri.', romaji: 'Digimon Adventure tri.', year: 2015, format: 'Movie', episodes: 6, role: 'essential', relation: 'Sequel' },
                    { key: 'dg-kizuna', title: 'Digimon Adventure: Last Evolution Kizuna', romaji: 'Digimon Adventure: Last Evolution Kizuna', year: 2020, format: 'Movie', episodes: 1, role: 'essential', relation: 'Sequel' },
                    { key: 'dg-02-beg', title: 'Digimon Adventure 02: The Beginning', romaji: 'Digimon Adventure 02: The Beginning', year: 2023, format: 'Movie', episodes: 1, role: 'essential', relation: 'Sequel' }
                ],
                orders: {
                    recommended: ['dg-adv', 'dg-02', 'dg-tri', 'dg-kizuna', 'dg-02-beg'],
                    release: ['dg-adv', 'dg-02', 'dg-tamers', 'dg-tri', 'dg-kizuna', 'dg-02-beg'],
                    completionist: ['dg-adv', 'dg-02', 'dg-tri', 'dg-kizuna', 'dg-02-beg', 'dg-tamers']
                }
            },
            {
                id: 'fr-steins-gate',
                name: 'Steins;Gate',
                alternativeNames: ['Steins Gate', 'Science Adventure'],
                description: 'A self-proclaimed mad scientist accidentally invents a device that sends text messages to the past, unleashing dire consequences.',
                adaptationStatus: 'complete_adaptation',
                adaptationNotes: 'Complete visual novel anime adaptation.',
                accent: '#f59e0b',
                secondary: '#10b981',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'sg-tv', title: 'Steins;Gate', romaji: 'Steins;Gate', japanese: 'シュタインズ・ゲート', year: 2011, format: 'TV Series', episodes: 24, role: 'essential' },
                    { key: 'sg-ova', title: 'Steins;Gate: Egoistic Poriomania', romaji: 'Steins;Gate: Oukoubakko no Poriomania', year: 2012, format: 'OVA', episodes: 1, role: 'side_story', note: 'Episode 25 epilogue OVA.' },
                    { key: 'sg-movie', title: 'Steins;Gate: The Movie - Load Region of Déjà Vu', romaji: 'Steins;Gate Movie: Fuka Ryouiki no Déjà vu', year: 2013, format: 'Movie', episodes: 1, role: 'side_story' },
                    { key: 'sg-23b', title: 'Steins;Gate: Divide by Zero (23β)', romaji: 'Steins;Gate: Kyoukaimenjou no Missing Link', year: 2015, format: 'Special', episodes: 1, role: 'essential', note: 'Alternate Episode 23 bridging into Steins;Gate 0.' },
                    { key: 'sg-0', title: 'Steins;Gate 0', romaji: 'Steins;Gate 0', japanese: 'シュタインズ・ゲート ゼロ', year: 2018, format: 'TV Series', episodes: 23, role: 'essential', relation: 'Sequel', note: 'Midquel/alternate timeline explaining the true ending.' }
                ],
                orders: {
                    recommended: ['sg-tv', 'sg-23b', 'sg-0', 'sg-ova', 'sg-movie'],
                    release: ['sg-tv', 'sg-ova', 'sg-movie', 'sg-23b', 'sg-0'],
                    chronological: ['sg-tv', 'sg-23b', 'sg-0', 'sg-ova', 'sg-movie']
                }
            },
            {
                id: 'fr-code-geass',
                name: 'Code Geass',
                alternativeNames: ['Code Geass: Lelouch of the Rebellion'],
                description: 'Exiled prince Lelouch obtains the power of Geass and leads a masked rebellion against the Holy Britannian Empire.',
                adaptationStatus: 'anime_original',
                adaptationNotes: 'Classic TV timeline plus alternate recap movie continuation.',
                accent: '#ef4444',
                secondary: '#a855f7',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'cg-r1', title: 'Code Geass: Lelouch of the Rebellion', romaji: 'Code Geass: Hangyaku no Lelouch', japanese: 'コードギアス 反逆のルルーシュ', year: 2006, format: 'TV Series', episodes: 25, role: 'essential' },
                    { key: 'cg-r2', title: 'Code Geass: Lelouch of the Rebellion R2', romaji: 'Code Geass: Hangyaku no Lelouch R2', year: 2008, format: 'Season', episodes: 25, role: 'essential', relation: 'Sequel' },
                    { key: 'cg-akito', title: 'Code Geass: Akito the Exiled', romaji: 'Code Geass: Boukoku no Akito', year: 2012, format: 'OVA', episodes: 5, role: 'side_story', note: 'European front side story set between R1 and R2.' },
                    { key: 'cg-recap', title: 'Code Geass Movie Trilogy (Initiation / Transgression / Glorification)', romaji: 'Code Geass: Hangyaku no Lelouch I-III', year: 2017, format: 'Recap Movie', episodes: 3, role: 'recap', note: 'Alternate universe compilation trilogy.' },
                    { key: 'cg-res', title: 'Code Geass: Lelouch of the Re;surrection', romaji: 'Code Geass: Fukkatsu no Lelouch', year: 2019, format: 'Movie', episodes: 1, role: 'optional', note: 'Follows the alternate movie trilogy timeline.' },
                    { key: 'cg-roze', title: 'Code Geass: Rozé of the Recapture', romaji: 'Code Geass: Dakkan no Rozé', year: 2024, format: 'ONA', episodes: 12, role: 'side_story', note: 'Sequel set in the movie timeline.' }
                ],
                orders: {
                    recommended: ['cg-r1', 'cg-r2'],
                    release: ['cg-r1', 'cg-r2', 'cg-akito', 'cg-recap', 'cg-res', 'cg-roze'],
                    completionist: ['cg-r1', 'cg-akito', 'cg-r2', 'cg-recap', 'cg-res', 'cg-roze'],
                    alternative: ['cg-recap', 'cg-res', 'cg-roze']
                }
            },
            {
                id: 'fr-cowboy-bebop',
                name: 'Cowboy Bebop',
                alternativeNames: ['Cowboy Bebop Franchise'],
                description: 'A ragtag crew of bounty hunters drifts across the solar system aboard the spaceship Bebop.',
                adaptationStatus: 'anime_original',
                adaptationNotes: 'Complete original television series and companion movie.',
                accent: '#00f0ff',
                secondary: '#f59e0b',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'cb-tv', title: 'Cowboy Bebop', romaji: 'Cowboy Bebop', japanese: 'カウボーイビバップ', kitsu: '1', year: 1998, format: 'TV Series', episodes: 26, role: 'essential' },
                    { key: 'cb-movie', title: 'Cowboy Bebop: The Movie', romaji: 'Cowboy Bebop: Tengoku no Tobira', japanese: 'カウボーイビバップ 天国の扉', aliases: ['knockin on heavens door'], year: 2001, format: 'Movie', episodes: 1, role: 'side_story', note: 'Takes place between Sessions 22 and 23.' }
                ],
                orders: {
                    recommended: ['cb-tv', 'cb-movie'],
                    release: ['cb-tv', 'cb-movie'],
                    completionist: ['cb-tv', 'cb-movie']
                }
            },
            {
                id: 'fr-hxh',
                name: 'Hunter x Hunter',
                alternativeNames: ['HxH', 'Hunter x Hunter 2011'],
                description: 'Gon Freecss takes the perilous Hunter Exam to follow in his legendary father’s footsteps.',
                adaptationStatus: 'incomplete_adaptation',
                adaptationNotes: '2011 series adapts through the Election arc; manga continues.',
                accent: '#10b981',
                secondary: '#eab308',
                sourceReferences: [
                    { label: 'AnimeInOrder', url: 'https://animeinorder.com/series' },
                    { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }
                ],
                lastVerifiedDate: '2026-12-19',
                entries: [
                    { key: 'hxh-1999', title: 'Hunter x Hunter (1999)', romaji: 'Hunter x Hunter', japanese: 'ハンター×ハンター', year: 1999, format: 'TV Series', episodes: 62, role: 'optional', note: 'Classic earlier adaptation.' },
                    { key: 'hxh-2011', title: 'Hunter x Hunter (2011)', romaji: 'Hunter x Hunter (2011)', japanese: 'HUNTER×HUNTER（2011）', aliases: ['hunter x hunter'], year: 2011, format: 'TV Series', episodes: 148, role: 'essential', note: 'Complete, recommended modern adaptation.' },
                    { key: 'hxh-m1', title: 'Hunter x Hunter: Phantom Rouge', romaji: 'Hunter x Hunter Movie 1: Phantom Rouge', year: 2013, format: 'Movie', episodes: 1, role: 'optional' },
                    { key: 'hxh-m2', title: 'Hunter x Hunter: The Last Mission', romaji: 'Hunter x Hunter Movie 2: The Last Mission', year: 2013, format: 'Movie', episodes: 1, role: 'optional' }
                ],
                orders: {
                    recommended: ['hxh-2011'],
                    release: ['hxh-1999', 'hxh-2011', 'hxh-m1', 'hxh-m2'],
                    completionist: ['hxh-2011', 'hxh-m1', 'hxh-m2'],
                    alternative: ['hxh-1999']
                }
            }
        ];
    },

    init() {
        if (this._initialized) return;
        this.MASTER_FRANCHISES = {};
        this.MASTER_ENTRIES = {};
        this.MASTER_WATCH_ORDERS = {};

        const raw = this._buildRawFranchises();
        raw.forEach(def => this._registerFranchiseDef(def, false));
        this._initialized = true;
    },

    _registerFranchiseDef(def, isUpdatePatch = false) {
        if (!def || !def.id || !def.name) return { added: false, entriesAdded: 0, entriesSkipped: 0 };

        const existingFr = this.MASTER_FRANCHISES[def.id];
        const fallbackCover = this.makePosterURI(def.name, def.accent || '#00f0ff', def.secondary || '#6366f1', 'WATCH ORDER');

        this.MASTER_FRANCHISES[def.id] = {
            id: def.id,
            name: def.name,
            alternativeNames: Array.isArray(def.alternativeNames) ? [...new Set([...(existingFr?.alternativeNames || []), ...def.alternativeNames])] : (existingFr?.alternativeNames || []),
            coverUrl: def.coverUrl || existingFr?.coverUrl || fallbackCover,
            fallbackCover,
            description: def.description || existingFr?.description || '',
            adaptationStatus: def.adaptationStatus || existingFr?.adaptationStatus || 'unknown',
            adaptationNotes: def.adaptationNotes || existingFr?.adaptationNotes || '',
            sourceReferences: Array.isArray(def.sourceReferences) && def.sourceReferences.length ? def.sourceReferences : (existingFr?.sourceReferences || [{ label: 'AnimeInOrder', url: 'https://animeinorder.com/series' }, { label: 'Chiaki', url: 'https://chiaki.site/?/tools/watch_order' }]),
            lastVerifiedDate: def.lastVerifiedDate || this.LAST_VERIFIED_DATE,
            isCustomUpdate: isUpdatePatch || !!existingFr?.isCustomUpdate
        };

        let entriesAdded = 0;
        let entriesSkipped = 0;
        const entryKeyToId = {};

        (def.entries || []).forEach(e => {
            const stableKey = e.key || e.entryId || e.id;
            if (!stableKey) return;
            const entryId = stableKey.startsWith(`${def.id}::`) ? stableKey : `${def.id}::${stableKey}`;
            entryKeyToId[stableKey] = entryId;
            entryKeyToId[entryId] = entryId;

            if (this.MASTER_ENTRIES[entryId] && isUpdatePatch) {
                // Update metadata safely without destroying existing IDs
                this.MASTER_ENTRIES[entryId] = {
                    ...this.MASTER_ENTRIES[entryId],
                    ...e,
                    id: entryId,
                    entryId,
                    franchiseId: def.id,
                    externalIds: {
                        kitsu: e.kitsu || e.externalIds?.kitsu || this.MASTER_ENTRIES[entryId].externalIds?.kitsu || null,
                        anilist: e.anilist || e.externalIds?.anilist || this.MASTER_ENTRIES[entryId].externalIds?.anilist || null,
                        mal: e.mal || e.externalIds?.mal || this.MASTER_ENTRIES[entryId].externalIds?.mal || null
                    },
                    titles: {
                        english: e.title || e.titles?.english || this.MASTER_ENTRIES[entryId].titles.english,
                        romanji: e.romaji || e.titles?.romanji || this.MASTER_ENTRIES[entryId].titles.romanji,
                        japanese: e.japanese || e.titles?.japanese || this.MASTER_ENTRIES[entryId].titles.japanese,
                        alternatives: [...new Set([...(this.MASTER_ENTRIES[entryId].titles.alternatives || []), ...(e.aliases || e.titles?.alternatives || [])])]
                    }
                };
                entriesSkipped++;
            } else {
                const eng = e.title || e.titles?.english || 'Untitled';
                const rom = e.romaji || e.titles?.romanji || eng;
                const jp = e.japanese || e.titles?.japanese || '';
                const alts = Array.isArray(e.aliases) ? e.aliases : (Array.isArray(e.titles?.alternatives) ? e.titles.alternatives : []);
                this.MASTER_ENTRIES[entryId] = {
                    id: entryId,
                    entryId,
                    franchiseId: def.id,
                    externalIds: {
                        kitsu: e.kitsu || e.externalIds?.kitsu ? String(e.kitsu || e.externalIds?.kitsu) : null,
                        anilist: e.anilist || e.externalIds?.anilist ? String(e.anilist || e.externalIds?.anilist) : null,
                        mal: e.mal || e.externalIds?.mal ? String(e.mal || e.externalIds?.mal) : null
                    },
                    titles: {
                        english: eng,
                        romanji: rom,
                        japanese: jp,
                        alternatives: alts
                    },
                    titleEnglish: eng,
                    titleRomanji: rom,
                    titleJapanese: jp,
                    year: e.year || null,
                    format: e.format || 'TV Series',
                    episodes: typeof e.episodes === 'number' ? e.episodes : (Number(e.totalProgress) || 0),
                    totalProgress: typeof e.episodes === 'number' ? e.episodes : (Number(e.totalProgress) || 0),
                    role: ['essential', 'optional', 'recap', 'side_story'].includes(e.role) ? e.role : 'essential',
                    relation: e.relation || '',
                    note: e.note || '',
                    coverUrl: e.coverUrl || fallbackCover,
                    category: 'anime'
                };
                entriesAdded++;
            }
        });

        // Register verified watch orders (omit empty/unavailable order types!)
        const existingOrders = this.MASTER_WATCH_ORDERS[def.id] || {};
        const nextOrders = { ...existingOrders };
        const incomingOrders = def.orders || {};

        Object.keys(incomingOrders).forEach(orderType => {
            if (!Array.isArray(incomingOrders[orderType])) return;
            const resolvedIds = incomingOrders[orderType]
                .map(k => entryKeyToId[k] || (this.MASTER_ENTRIES[k] ? k : null) || (this.MASTER_ENTRIES[`${def.id}::${k}`] ? `${def.id}::${k}` : null))
                .filter(Boolean);
            const unique = [...new Set(resolvedIds)];
            if (unique.length > 0) {
                nextOrders[orderType] = unique;
            }
        });

        // Ensure at least recommended/release if entries exist
        const allFrEntryIds = Object.values(this.MASTER_ENTRIES)
            .filter(item => item.franchiseId === def.id)
            .map(item => item.entryId);
        if (!nextOrders.recommended && nextOrders.release) nextOrders.recommended = [...nextOrders.release];
        if (!nextOrders.release && allFrEntryIds.length) nextOrders.release = [...allFrEntryIds];
        if (!nextOrders.recommended && allFrEntryIds.length) nextOrders.recommended = [...allFrEntryIds];

        this.MASTER_WATCH_ORDERS[def.id] = nextOrders;

        return { added: !existingFr, entriesAdded, entriesSkipped };
    },

    loadUpdates(patchObj) {
        this.init();
        if (!patchObj || !Array.isArray(patchObj.franchises)) return;
        this._customUpdates = patchObj;
        patchObj.franchises.forEach(def => this._registerFranchiseDef(def, true));
        this.rebuildIndexes();
    },

    importFranchiseUpdateJSON(payload) {
        this.init();
        const franchisesList = Array.isArray(payload?.franchises) ? payload.franchises : (payload?.id ? [payload] : null);
        if (!franchisesList || franchisesList.length === 0) {
            throw new Error('JSON must contain a "franchises" array or a single franchise object with "id", "name", and "entries".');
        }

        let franchisesAdded = 0;
        let franchisesUpdated = 0;
        let entriesAdded = 0;
        let entriesSkipped = 0;
        const storedPatches = Array.isArray(this._customUpdates?.franchises) ? [...this._customUpdates.franchises] : [];

        franchisesList.forEach(def => {
            if (!def.id || !def.name || !Array.isArray(def.entries)) return;
            const res = this._registerFranchiseDef(def, true);
            if (res.added) franchisesAdded++;
            else franchisesUpdated++;
            entriesAdded += res.entriesAdded;
            entriesSkipped += res.entriesSkipped;

            const existingIdx = storedPatches.findIndex(p => p.id === def.id);
            if (existingIdx >= 0) storedPatches[existingIdx] = def;
            else storedPatches.push(def);
        });

        const patchBundle = {
            schemaVersion: this.SCHEMA_VERSION,
            lastUpdatedDate: new Date().toISOString().slice(0, 10),
            franchises: storedPatches
        };
        this._customUpdates = patchBundle;
        this.rebuildIndexes();

        return {
            patchBundle,
            summary: { franchisesAdded, franchisesUpdated, entriesAdded, entriesSkipped }
        };
    },

    exportMasterDBJSON() {
        this.init();
        const franchises = this.getAllFranchises().map(fr => ({
            id: fr.id,
            name: fr.name,
            alternativeNames: fr.alternativeNames,
            description: fr.description,
            adaptationStatus: fr.adaptationStatus,
            adaptationNotes: fr.adaptationNotes,
            sourceReferences: fr.sourceReferences,
            lastVerifiedDate: fr.lastVerifiedDate,
            entries: this.getAllEntriesForFranchise(fr.id).map(e => ({
                key: e.entryId.replace(`${fr.id}::`, ''),
                title: e.titles.english,
                romaji: e.titles.romanji,
                japanese: e.titles.japanese,
                aliases: e.titles.alternatives,
                externalIds: e.externalIds,
                year: e.year,
                format: e.format,
                episodes: e.episodes,
                role: e.role,
                relation: e.relation,
                note: e.note
            })),
            orders: Object.fromEntries(
                Object.entries(this.MASTER_WATCH_ORDERS[fr.id] || {}).map(([k, ids]) => [
                    k,
                    ids.map(id => id.replace(`${fr.id}::`, ''))
                ])
            )
        }));
        return {
            schemaVersion: this.SCHEMA_VERSION,
            exportedAt: new Date().toISOString(),
            lastVerifiedDate: this.LAST_VERIFIED_DATE,
            franchises
        };
    },

    _entriesByFranchise: new Map(),
    _idxByMal: new Map(),
    _idxByAnilist: new Map(),
    _idxByKitsu: new Map(),
    _idxByTitle: new Map(),
    _allFranchisesCache: null,
    _dbVersion: 0,
    _lastMatchSig: null,
    _matchAbortCtrl: null,
    _statsFetchedAt: 0,

    _normIndexTitle(str) {
        if (window.UIModule && typeof UIModule.normalizeTitle === 'function') {
            return UIModule.normalizeTitle(str);
        }
        return String(str || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    },

    _addRevIndex(map, key, frId) {
        if (!key) return;
        let set = map.get(key);
        if (!set) {
            set = new Set();
            map.set(key, set);
        }
        set.add(frId);
    },

    _indexSingleEntry(e) {
        if (!e || !e.franchiseId) return;
        const fid = e.franchiseId;
        if (e.externalIds?.mal) this._addRevIndex(this._idxByMal, String(e.externalIds.mal), fid);
        if (e.externalIds?.anilist) this._addRevIndex(this._idxByAnilist, String(e.externalIds.anilist), fid);
        if (e.externalIds?.kitsu) this._addRevIndex(this._idxByKitsu, String(e.externalIds.kitsu), fid);
        const candidates = [
            e.titles?.english,
            e.titles?.romanji,
            e.titles?.japanese,
            ...(Array.isArray(e.titles?.alternatives) ? e.titles.alternatives : [])
        ];
        for (let i = 0; i < candidates.length; i++) {
            const raw = String(candidates[i] || '').trim();
            if (!raw) continue;
            if (/[^\x00-\x7F]/.test(raw)) {
                this._addRevIndex(this._idxByTitle, raw.toLowerCase().replace(/\s+/g, ''), fid);
            }
            const norm = this._normIndexTitle(raw);
            if (norm) this._addRevIndex(this._idxByTitle, norm, fid);
        }
    },

    rebuildIndexes() {
        this._entriesByFranchise.clear();
        this._idxByMal.clear();
        this._idxByAnilist.clear();
        this._idxByKitsu.clear();
        this._idxByTitle.clear();
        this._allFranchisesCache = null;

        const allEntries = Object.values(this.MASTER_ENTRIES);
        for (let i = 0; i < allEntries.length; i++) {
            const e = allEntries[i];
            if (!e || !e.franchiseId) continue;
            let list = this._entriesByFranchise.get(e.franchiseId);
            if (!list) {
                list = [];
                this._entriesByFranchise.set(e.franchiseId, list);
            }
            list.push(e);
            this._indexSingleEntry(e);
        }
        this._dbVersion++;
    },

    getVersion() {
        this.init();
        if (this._entriesByFranchise.size === 0 && Object.keys(this.MASTER_ENTRIES).length > 0) {
            this.rebuildIndexes();
        }
        return this._dbVersion;
    },

    findCandidateFranchiseIds(userAnimeEntries = []) {
        this.init();
        if (this._entriesByFranchise.size === 0 && Object.keys(this.MASTER_ENTRIES).length > 0) {
            this.rebuildIndexes();
        }
        const candidates = new Set();
        for (let i = 0; i < userAnimeEntries.length; i++) {
            const u = userAnimeEntries[i];
            if (!u || (u.category && u.category !== 'anime')) continue;
            const mal = u.externalIds?.mal ? String(u.externalIds.mal) : (u.source?.provider === 'mal' && u.source?.providerId ? String(u.source.providerId) : null);
            const ani = u.externalIds?.anilist ? String(u.externalIds.anilist) : (u.source?.provider === 'anilist' && u.source?.providerId ? String(u.source.providerId) : null);
            const kit = u.externalIds?.kitsu ? String(u.externalIds.kitsu) : (u.source?.provider === 'kitsu' && u.source?.providerId ? String(u.source.providerId) : null);
            if (mal) {
                const hits = this._idxByMal.get(mal);
                if (hits) hits.forEach(id => candidates.add(id));
            }
            if (ani) {
                const hits = this._idxByAnilist.get(ani);
                if (hits) hits.forEach(id => candidates.add(id));
            }
            if (kit) {
                const hits = this._idxByKitsu.get(kit);
                if (hits) hits.forEach(id => candidates.add(id));
            }
            const tList = [
                u.titleEnglish, u.titleRomanji, u.titleJapanese, u.title,
                u.titles?.english, u.titles?.romanji, u.titles?.japanese,
                ...(Array.isArray(u.titles?.alternatives) ? u.titles.alternatives : [])
            ];
            for (let j = 0; j < tList.length; j++) {
                const raw = String(tList[j] || '').trim();
                if (!raw) continue;
                if (/[^\x00-\x7F]/.test(raw)) {
                    const hits = this._idxByTitle.get(raw.toLowerCase().replace(/\s+/g, ''));
                    if (hits) hits.forEach(id => candidates.add(id));
                }
                const norm = this._normIndexTitle(raw);
                if (norm) {
                    const hits = this._idxByTitle.get(norm);
                    if (hits) hits.forEach(id => candidates.add(id));
                }
            }
        }
        return candidates;
    },

    getAllFranchises() {
        this.init();
        if (!this._allFranchisesCache) {
            this._allFranchisesCache = Object.values(this.MASTER_FRANCHISES);
        }
        return this._allFranchisesCache;
    },

    getFranchiseById(id) {
        this.init();
        return this.MASTER_FRANCHISES[id] || null;
    },

    getEntryById(entryId) {
        this.init();
        return this.MASTER_ENTRIES[entryId] || null;
    },

    getAllEntriesForFranchise(franchiseId) {
        this.init();
        if (this._entriesByFranchise.size === 0 && Object.keys(this.MASTER_ENTRIES).length > 0) {
            this.rebuildIndexes();
        }
        return this._entriesByFranchise.get(franchiseId) || [];
    },

    getAvailableOrderTypes(franchiseId) {
        this.init();
        const orders = this.MASTER_WATCH_ORDERS[franchiseId] || {};
        const knownKeys = [
            'recommended', 'broadcast', 'release', 'chronological', 'completionist', 'alternative',
            'reading', 'reading_recommended', 'reading_release', 'reading_chronological'
        ];
        const extraKeys = Object.keys(orders).filter(k => !knownKeys.includes(k));
        return [...knownKeys, ...extraKeys].filter(k => Array.isArray(orders[k]) && orders[k].length > 0);
    },

    getOrderedEntries(franchiseId, orderType = 'recommended') {
        this.init();
        const orders = this.MASTER_WATCH_ORDERS[franchiseId] || {};
        const available = this.getAvailableOrderTypes(franchiseId);
        const selectedKey = orders[orderType]?.length ? orderType : (available[0] || 'recommended');
        const ids = orders[selectedKey] || [];
        return ids.map(id => this.MASTER_ENTRIES[id]).filter(Boolean);
    },

    serverStats: null,
    _serverSyncInFlight: false,

    applyFullDatabase(dbPayload, sourceLabel = 'published', meta = null) {
        this.init();
        if (!dbPayload || typeof dbPayload !== 'object' || !dbPayload.franchises) return false;
        const rawMap = Array.isArray(dbPayload.franchises)
            ? Object.fromEntries(dbPayload.franchises.filter(f => f && f.id).map(f => [f.id, f]))
            : dbPayload.franchises;

        const { franchises: _f, ...rest } = dbPayload;
        this._rawDbExtras = JSON.parse(JSON.stringify(rest || {}));
        this._rawFranchises = {};

        this.MASTER_FRANCHISES = {};
        this.MASTER_ENTRIES = {};
        this.MASTER_WATCH_ORDERS = {};
        this._entriesByFranchise.clear();
        this._idxByMal.clear();
        this._idxByAnilist.clear();
        this._idxByKitsu.clear();
        this._idxByTitle.clear();
        this._allFranchisesCache = null;

        Object.entries(rawMap).forEach(([id, rawFr]) => {
            if (!rawFr || typeof rawFr !== 'object') return;
            const fr = rawFr.id ? rawFr : { ...rawFr, id };
            this._registerRawMasterFranchise(fr);
        });

        this._activeSource = sourceLabel || 'published';
        this._activeMeta = meta || null;
        this.LAST_VERIFIED_DATE = String(dbPayload.lastUpdatedAt || this.LAST_VERIFIED_DATE).slice(0, 10);
        this.rebuildIndexes();
        return true;
    },

    _registerRawMasterFranchise(rawFr) {
        if (!rawFr || !rawFr.id || !rawFr.name) return null;
        const cloned = JSON.parse(JSON.stringify(rawFr));
        const id = String(cloned.id);
        this._rawFranchises[id] = cloned;

        const accent = cloned.accent || '#06b6d4';
        const secondary = cloned.secondary || '#6366f1';
        const fallbackCover = cloned.fallbackCover || this.makePosterURI(cloned.name, accent, secondary);

        this.MASTER_FRANCHISES[id] = {
            ...cloned,
            id,
            name: String(cloned.name),
            alternativeNames: Array.isArray(cloned.alternativeNames) ? cloned.alternativeNames : [],
            description: String(cloned.description || ''),
            chiakiGroupId: cloned.chiakiGroupId ?? null,
            chiakiCategories: Array.isArray(cloned.chiakiCategories) ? cloned.chiakiCategories : [],
            adaptationStatus: String(cloned.adaptationStatus || ''),
            adaptationNotes: String(cloned.adaptationNotes || ''),
            accent,
            secondary,
            coverUrl: String(cloned.coverUrl || ''),
            fallbackCover,
            sourceReferences: Array.isArray(cloned.sourceReferences) ? cloned.sourceReferences : [],
            sourceUrl: String(cloned.sourceUrl || ''),
            dataSource: String(cloned.dataSource || 'manual'),
            verificationStatus: String(cloned.verificationStatus || 'curated_baseline'),
            incompleteReason: cloned.incompleteReason ?? null,
            lastVerifiedDate: String(cloned.lastVerifiedDate || this.LAST_VERIFIED_DATE)
        };
        delete this.MASTER_FRANCHISES[id].entries;
        delete this.MASTER_FRANCHISES[id].orders;

        // Remove any previous entries for this franchise ID before re-adding
        const oldEntries = this._entriesByFranchise.get(id) || [];
        oldEntries.forEach(old => {
            if (old?.entryId) delete this.MASTER_ENTRIES[old.entryId];
        });

        const rawEntries = Array.isArray(cloned.entries) ? cloned.entries : [];
        const keyToId = {};
        const frList = [];
        rawEntries.forEach((e, idx) => {
            if (!e || typeof e !== 'object') return;
            const key = String(e.key || (e.entryId ? String(e.entryId).replace(`${id}::`, '') : `entry-${idx + 1}`)).trim();
            const entryId = String(e.entryId || `${id}::${key}`).trim();
            const eng = e.titles?.english || e.title || e.titleEnglish || 'Untitled';
            const rom = e.titles?.romanji || e.romaji || e.titleRomanji || eng;
            const jp = e.titles?.japanese || e.japanese || e.titleJapanese || '';
            const alts = Array.isArray(e.titles?.alternatives)
                ? e.titles.alternatives
                : (Array.isArray(e.aliases) ? e.aliases : []);
            const format = String(e.format || 'TV Series');
            const category = e.category
                ? (String(e.category).toLowerCase() === 'manga' ? 'manga' : 'anime')
                : (/manga|light novel|novel|manhwa|manhua|webtoon|one-shot/i.test(format) ? 'manga' : 'anime');

            const normalizedEntry = {
                ...e,
                id: entryId,
                entryId,
                franchiseId: id,
                key,
                category,
                titles: {
                    ...(e.titles && typeof e.titles === 'object' ? e.titles : {}),
                    english: eng,
                    romanji: rom,
                    japanese: jp,
                    alternatives: alts
                },
                titleEnglish: eng,
                titleRomanji: rom,
                titleJapanese: jp,
                externalIds: {
                    ...(e.externalIds && typeof e.externalIds === 'object' ? e.externalIds : {}),
                    kitsu: (e.externalIds?.kitsu ?? e.kitsu) ? String(e.externalIds?.kitsu ?? e.kitsu) : null,
                    anilist: (e.externalIds?.anilist ?? e.anilist) ? String(e.externalIds?.anilist ?? e.anilist) : null,
                    mal: (e.externalIds?.mal ?? e.mal) ? String(e.externalIds?.mal ?? e.mal) : null
                },
                year: e.year !== undefined && e.year !== null && e.year !== '' ? Number(e.year) : null,
                releaseDate: String(e.releaseDate || (e.year ? String(e.year) : '')),
                format,
                episodes: e.episodes !== undefined && e.episodes !== null && e.episodes !== '' ? Number(e.episodes) : (Number(e.totalProgress) || null),
                chapters: e.chapters !== undefined && e.chapters !== null && e.chapters !== '' ? Number(e.chapters) : null,
                totalProgress: category === 'manga'
                    ? (Number(e.chapters) || Number(e.totalProgress) || 0)
                    : (Number(e.episodes) || Number(e.totalProgress) || 0),
                durationMinutes: e.durationMinutes ?? null,
                role: ['essential', 'optional', 'recap', 'side_story'].includes(e.role) ? e.role : 'optional',
                relation: String(e.relation || ''),
                note: String(e.note || ''),
                watchOrderPosition: Number(e.watchOrderPosition) || (idx + 1),
                coverUrl: String(e.coverUrl || ''),
                sourceUrl: String(e.sourceUrl || (e.externalIds?.mal ? `https://myanimelist.net/anime/${e.externalIds.mal}` : '')),
                dataSource: String(e.dataSource || cloned.dataSource || 'manual')
            };
            this.MASTER_ENTRIES[entryId] = normalizedEntry;
            frList.push(normalizedEntry);
            keyToId[key] = entryId;
            keyToId[entryId] = entryId;
        });

        this._entriesByFranchise.set(id, frList);

        const nextOrders = {};
        const rawOrders = cloned.orders && typeof cloned.orders === 'object' ? cloned.orders : {};
        Object.entries(rawOrders).forEach(([k, ids]) => {
            if (!Array.isArray(ids)) return;
            const resolved = [];
            const seen = new Set();
            ids.forEach(ref => {
                const rid = keyToId[String(ref)] || (this.MASTER_ENTRIES[ref] ? ref : null) || (this.MASTER_ENTRIES[`${id}::${ref}`] ? `${id}::${ref}` : null);
                if (rid && !seen.has(rid)) {
                    seen.add(rid);
                    resolved.push(rid);
                }
            });
            if (resolved.length > 0) nextOrders[k] = resolved;
        });
        if (!Object.keys(nextOrders).length && frList.length > 0) {
            const hasAnime = frList.some(e => e.category !== 'manga');
            const hasManga = frList.some(e => e.category === 'manga');
            if (hasAnime) nextOrders.recommended = frList.filter(e => e.category !== 'manga').map(e => e.entryId);
            if (hasManga) nextOrders.reading = frList.filter(e => e.category === 'manga').map(e => e.entryId);
            if (!nextOrders.recommended && !nextOrders.reading) nextOrders.recommended = frList.map(e => e.entryId);
        }
        this.MASTER_WATCH_ORDERS[id] = nextOrders;
        return this.MASTER_FRANCHISES[id];
    },

    upsertFranchise(rawFr) {
        this.init();
        const saved = this._registerRawMasterFranchise(rawFr);
        if (!saved) return null;
        this.rebuildIndexes();
        return saved;
    },

    deleteFranchise(franchiseId) {
        this.init();
        const id = String(franchiseId || '');
        if (!id || !this.MASTER_FRANCHISES[id]) return false;
        const oldEntries = this._entriesByFranchise.get(id) || [];
        oldEntries.forEach(e => {
            if (e?.entryId) delete this.MASTER_ENTRIES[e.entryId];
        });
        delete this.MASTER_FRANCHISES[id];
        delete this.MASTER_WATCH_ORDERS[id];
        delete this._rawFranchises[id];
        this._entriesByFranchise.delete(id);
        this.rebuildIndexes();
        return true;
    },

    exportFullDatabaseJSON() {
        this.init();
        const franchises = {};
        Object.keys(this.MASTER_FRANCHISES).forEach(id => {
            const fr = this.MASTER_FRANCHISES[id];
            const rawFr = this._rawFranchises[id] ? JSON.parse(JSON.stringify(this._rawFranchises[id])) : {};
            const entries = (this.getAllEntriesForFranchise(id) || []).map((e, idx) => {
                const { id: _ignoredId, titleEnglish: _te, titleRomanji: _tr, titleJapanese: _tj, totalProgress: _tp, ...cleanEntry } = e;
                return {
                    ...cleanEntry,
                    entryId: e.entryId,
                    franchiseId: id,
                    key: e.key || String(e.entryId).replace(`${id}::`, ''),
                    watchOrderPosition: e.watchOrderPosition || (idx + 1)
                };
            });
            const orders = {};
            Object.entries(this.MASTER_WATCH_ORDERS[id] || {}).forEach(([k, ids]) => {
                if (Array.isArray(ids) && ids.length > 0) orders[k] = [...ids];
            });
            franchises[id] = {
                ...rawFr,
                ...fr,
                id,
                name: fr.name,
                entries,
                orders
            };
        });
        return {
            ...(this._rawDbExtras || {}),
            schemaVersion: 3,
            lastUpdatedAt: new Date().toISOString(),
            franchises
        };
    },

    // Kept as harmless alias for compatibility
    registerServerFranchise(fr) {
        return this.upsertFranchise(fr);
    },

    // Static-first build: backend API sync is disabled so zero unnecessary /api/ requests occur
    async syncStatsFromServer() {
        return null;
    },

    async syncMatchedWithServer() {
        return { matched: 0, connected: false, changed: false };
    },

    async fetchFranchiseDetail() {
        return null;
    },

    getStats() {
        this.init();
        const list = this.getAllFranchises();
        const franchises = list.length;
        const entries = Object.keys(this.MASTER_ENTRIES).length;
        let verifiedChiaki = 0;
        let curatedBaseline = 0;
        let incompleteCount = 0;
        let entriesWithMalId = 0;
        for (let i = 0; i < list.length; i++) {
            const vs = list[i].verificationStatus;
            if (vs === 'verified_chiaki') verifiedChiaki++;
            else if (vs === 'curated_baseline') curatedBaseline++;
            else if (vs === 'incomplete') incompleteCount++;
        }
        const allEntries = Object.values(this.MASTER_ENTRIES);
        for (let i = 0; i < allEntries.length; i++) {
            if (allEntries[i]?.externalIds?.mal) entriesWithMalId++;
        }
        const lastUpdated = this._activeMeta?.savedAt
            ? String(this._activeMeta.savedAt).slice(0, 10)
            : (this._rawDbExtras?.lastUpdatedAt ? String(this._rawDbExtras.lastUpdatedAt).slice(0, 10) : (this._customUpdates?.lastUpdatedDate || this.LAST_VERIFIED_DATE));
        return {
            franchises,
            entries,
            lastUpdated,
            verifiedChiaki,
            curatedBaseline,
            incompleteCount,
            entriesWithMalId,
            activeSource: this._activeSource,
            serverConnected: false
        };
    }
};

WatchOrderDB.init();
window.WatchOrderDB = WatchOrderDB;
