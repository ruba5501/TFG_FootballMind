const FORMACIONES = {
    '4-3-3': {
        def: 4, med: 3, del: 3,
        posiciones: ['POR', 'LI', 'DFC', 'DFC', 'LD', 'MC', 'MC', 'MC', 'EI', 'DC', 'ED'],
        coordenadas: [
            {t:85, l:50},
            {t:70, l:15}, {t:75, l:38}, {t:75, l:62}, {t:70, l:85},
            {t:40, l:25}, {t:45, l:50}, {t:40, l:75},
            {t:20, l:15}, {t:15, l:50}, {t:20, l:85}
        ]
    },
    '4-3-3 (defensivo)': {
        def: 4, med: 3, del: 3,
        posiciones: ['POR', 'LI', 'DFC', 'DFC', 'LD', 'MC', 'MCD', 'MC', 'EI', 'DC', 'ED'],
        coordenadas: [
            {t:85, l:50},
            {t:70, l:15}, {t:75, l:38}, {t:75, l:62}, {t:70, l:85},
            {t:40, l:25}, {t:55, l:50}, {t:40, l:75},
            {t:20, l:15}, {t:15, l:50}, {t:20, l:85}
        ]
    },
    '4-3-3 (falso 9)': {
        def: 4, med: 3, del: 3,
        posiciones: ['POR', 'LI', 'DFC', 'DFC', 'LD', 'MC', 'MC', 'MC', 'EI', 'SD', 'ED'],
        coordenadas: [
            {t:85, l:50},
            {t:70, l:15}, {t:75, l:38}, {t:75, l:62}, {t:70, l:85},
            {t:40, l:25}, {t:45, l:50}, {t:40, l:75},
            {t:20, l:15}, {t:20, l:50}, {t:20, l:85}
        ]
    },
    '4-4-2': {
        def: 4, med: 4, del: 2,
        posiciones: ['POR', 'LI', 'DFC', 'DFC', 'LD', 'MI', 'MC', 'MC', 'MD', 'DC', 'DC'],
        coordenadas: [
            {t:85, l:50},
            {t:70, l:15}, {t:75, l:38}, {t:75, l:62}, {t:70, l:85},
            {t:45, l:15}, {t:45, l:38}, {t:45, l:62}, {t:45, l:85},
            {t:20, l:35}, {t:20, l:65}
        ]
    },
    '4-4-2 (rombo)': {
        def: 4, med: 4, del: 2,
        posiciones: ['POR', 'LI', 'DFC', 'DFC', 'LD', 'MCD', 'MC', 'MC', 'MCO', 'DC', 'DC'],
        coordenadas: [
            {t:85, l:50},
            {t:70, l:15}, {t:75, l:38}, {t:75, l:62}, {t:70, l:85},
            {t:56, l:50}, {t:44, l:28}, {t:44, l:72}, {t:30, l:50},
            {t:18, l:35}, {t:18, l:65}
        ]
    },
    '4-2-3-1': {
        def: 4, med: 5, del: 1,
        posiciones: ['POR', 'LI', 'DFC', 'DFC', 'LD', 'MC', 'MC', 'EI', 'MCO', 'ED', 'DC'],
        coordenadas: [
            {t:85, l:50},
            {t:72, l:15}, {t:75, l:38}, {t:75, l:62}, {t:72, l:85},
            {t:45, l:30}, {t:45, l:70},
            {t:20, l:15}, {t:30, l:50}, {t:20, l:85},
            {t:15, l:50}
        ]
    },
    '4-2-3-1 (defensivo)': {
        def: 4, med: 5, del: 1,
        posiciones: ['POR', 'LI', 'DFC', 'DFC', 'LD', 'MCD', 'MCD', 'MI', 'MCO', 'MD', 'DC'],
        coordenadas: [
            {t:85, l:50},
            {t:72, l:15}, {t:75, l:38}, {t:75, l:62}, {t:72, l:85},
            {t:55, l:30}, {t:55, l:70},
            {t:35, l:15}, {t:30, l:50}, {t:35, l:85},
            {t:15, l:50}
        ]
    },
    '4-1-4-1': {
        def: 4, med: 5, del: 1,
        posiciones: ['POR', 'LI', 'DFC', 'DFC', 'LD', 'MCD', 'MI', 'MC', 'MC', 'MD', 'DC'],
        coordenadas: [
            {t:85, l:50},
            {t:72, l:15}, {t:75, l:38}, {t:75, l:62}, {t:72, l:85},
            {t:56, l:50},
            {t:38, l:15}, {t:40, l:38}, {t:40, l:62}, {t:38, l:85},
            {t:16, l:50}
        ]
    },
    '4-1-2-1-2': {
        def: 4, med: 4, del: 2,
        posiciones: ['POR', 'LI', 'DFC', 'DFC', 'LD', 'MC', 'MCD', 'MC', 'MCO', 'DC', 'DC'],
        coordenadas: [
            {t:85, l:50},
            {t:72, l:15}, {t:75, l:38}, {t:75, l:62}, {t:72, l:85},
            {t:40, l:30}, {t:55, l:50}, {t:40, l:70},
            {t:30, l:50},
            {t:15, l:35}, {t:15, l:65}
        ]
    },
    '5-2-1-2': {
        def: 5, med: 3, del: 2,
        posiciones: ['POR', 'CAI', 'DFC', 'DFC', 'DFC', 'CAD', 'MC', 'MC', 'MCO', 'DC', 'DC'],
        coordenadas: [
            {t:85, l:50},
            {t:55, l:15}, {t:75, l:24}, {t:75, l:50}, {t:75, l:76}, {t:55, l:85},
            {t:45, l:35}, {t:45, l:65},
            {t:30, l:50},
            {t:20, l:35}, {t:20, l:65}
        ]
    },
    '5-3-2': {
        def: 5, med: 3, del: 2,
        posiciones: ['POR', 'CAI', 'DFC', 'DFC', 'DFC', 'CAD', 'MC', 'MC', 'MC', 'DC', 'DC'],
        coordenadas: [
            {t:85, l:50},
            {t:55, l:15}, {t:75, l:24}, {t:75, l:50}, {t:75, l:76}, {t:55, l:85},
            {t:40, l:35}, {t:45, l:50}, {t:40, l:65},
            {t:20, l:35}, {t:20, l:65}
        ]
    },
    '5-4-1': {
        def: 5, med: 4, del: 1,
        posiciones: ['POR', 'CAI', 'DFC', 'DFC', 'DFC', 'CAD', 'MI', 'MC', 'MC', 'MD', 'DC'],
        coordenadas: [
            {t:85, l:50},
            {t:55, l:15}, {t:75, l:24}, {t:75, l:50}, {t:75, l:76}, {t:55, l:85},
            {t:38, l:15}, {t:42, l:38}, {t:42, l:62}, {t:38, l:85},
            {t:16, l:50}
        ]
    },
    '3-5-2': {
        def: 5, med: 3, del: 2,
        posiciones: ['POR', 'CAI', 'DFC', 'DFC', 'DFC', 'CAD', 'MC', 'MC', 'MC', 'DC', 'DC'],
        coordenadas: [
            {t:85, l:50},
            {t:48, l:15}, {t:75, l:24}, {t:75, l:50}, {t:75, l:76}, {t:48, l:85},
            {t:38, l:32}, {t:44, l:50}, {t:38, l:68},
            {t:18, l:35}, {t:18, l:65}
        ]
    },
    '3-4-2-1': {
        def: 5, med: 4, del: 1,
        posiciones: ['POR', 'CAI', 'DFC', 'DFC', 'DFC', 'CAD', 'MC', 'MC', 'MCO', 'MCO', 'DC'],
        coordenadas: [
            {t:85, l:50},
            {t:48, l:15}, {t:75, l:24}, {t:75, l:50}, {t:75, l:76}, {t:48, l:85},
            {t:42, l:35}, {t:42, l:65},
            {t:26, l:35}, {t:26, l:65},
            {t:15, l:50}
        ]
    },
    '3-2-2-3': {
        def: 3, med: 4, del: 3,
        posiciones: ['POR', 'DFC', 'DFC', 'DFC', 'MC', 'MC', 'EI', 'ED', 'SD', 'DC', 'SD'],
        coordenadas: [
            {t:85, l:50},
            {t:75, l:24}, {t:75, l:50}, {t:75, l:76},
            {t:45, l:30}, {t:45, l:70},
            {t:25, l:15}, {t:25, l:85},
            {t:20, l:35}, {t:15, l:50}, {t:20, l:65}
        ]
    }
};

module.exports = { FORMACIONES };