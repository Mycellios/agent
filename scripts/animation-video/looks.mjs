// Looks: the visual identity a person picks on the launch card. Each one is a base style (how the
// stage draws: 2d, 3d, cartoon, noir) plus overrides for palette, subtitle colors, film finish,
// bloom and, in the 3D base, a fixed motif. Plain data only: nothing here comes from the model or
// the person except the id, which must be one of these keys.
export const LOOKS = {
  '2d': {base: '2d', label: '2D'},
  '3d': {base: '3d', label: '3D'},
  cartoon: {base: 'cartoon', label: 'Cartoon'},
  noir: {base: 'noir', label: 'Noir'},
  synthwave: {
    base: '3d', label: 'Synthwave', motif: 4,
    style: {
      palettes: [['#14052e', '#ff2e97', '#ffe14d', '#00e5ff'], ['#1c0640', '#b967ff', '#ff71ce', '#01cdfe']],
      sub: {ink: '#ffffff', dim: '#ffffff', hot: '#ffe14d', out: '#14052e'}, bokeh: '#ff71ce', artBackdrop: '#0d0221',
    },
    finish: {bloom: 0.4, grain: 5, saturation: 1.18, contrast: 1.08}, bloom: [0.7, 0.6, 0.7],
  },
  galaxy: {
    base: '3d', label: 'Galaxy', motif: 3,
    style: {
      palettes: [['#05030f', '#7b5cff', '#f2ecff', '#46e3ff'], ['#07101f', '#3a86ff', '#e8f1ff', '#ff6bd6']],
      sub: {ink: '#ffffff', dim: '#ffffff', hot: '#46e3ff', out: '#05030f'}, bokeh: '#b8a8ff', artBackdrop: '#020108',
    },
    finish: {bloom: 0.45, grain: 6, saturation: 1.1, contrast: 1.08}, bloom: [0.6, 0.7, 0.55],
  },
  glass: {
    base: '3d', label: 'Glass', motif: 0,
    style: {
      palettes: [['#e4ecfb', '#6f9bff', '#ffffff', '#ff8fb1'], ['#ece6fb', '#8f7cff', '#ffffff', '#4fd1c1']],
      ink: '#1b2742', captionBox: '#ffffff', captionInk: '#26324d', captionHot: '#3d5afe',
      sub: {ink: '#1b2742', dim: '#1b2742', hot: '#5134ae'}, bokeh: '#ffffff', artBackdrop: '#cfdcf5',
    },
    finish: {bloom: 0.04, grain: 4, saturation: 1.08, contrast: 1.1}, bloom: [0.06, 0.3, 0.98],
  },
  paper: {
    base: '2d', label: 'Paper',
    style: {palettes: [['#f1e7d3', '#c8553d', '#e0a458', '#2e4057'], ['#efe6da', '#588157', '#dda15e', '#344e41'], ['#f4ebdc', '#3d6a8c', '#e07a5f', '#1f2d3d']]},
    finish: {bloom: 0.06, grain: 9, saturation: 0.98, contrast: 1.04},
  },
  popart: {
    base: 'cartoon', label: 'Pop art',
    style: {
      palettes: [['#ffe600', '#ff2d55', '#111111', '#00a8ff'], ['#ff2d55', '#ffe600', '#ffffff', '#111111'], ['#00a8ff', '#ffe600', '#ff2d55', '#111111']],
      sub: {ink: '#ffffff', dim: '#ffffff', hot: '#ffe600', out: '#111111'},
    },
    finish: {bloom: 0.04, grain: 3, saturation: 1.22, contrast: 1.12},
  },
  vhs: {
    base: 'cartoon', label: 'VHS',
    style: {
      palettes: [['#1b1b3a', '#ff6b6b', '#ffd93d', '#6bcbef'], ['#2b1d3a', '#f78fb3', '#f5cd79', '#63cdda'], ['#15233a', '#ff9f43', '#feca57', '#54a0ff']],
      ink: '#f5f0ff', captionBox: '#1b1b3a', captionInk: '#ffffff', captionHot: '#feca57',
      sub: {ink: '#ffffff', dim: '#ffffff', hot: '#feca57', out: '#15233a'}, bokeh: '#ff9f9f',
    },
    finish: {bloom: 0.2, grain: 16, saturation: 0.96, contrast: 1.1, extra: 'rgbashift=rh=4:bh=-4:gv=1'},
  },
  forest: {
    base: '2d', label: 'Forest',
    style: {palettes: [['#e6efdc', '#4f7942', '#d9a441', '#2f4f2f'], ['#dfe9d2', '#6a994e', '#f2cc8f', '#386641'], ['#e9efd8', '#7a9e3b', '#e76f51', '#3a5a40']]},
    finish: {bloom: 0.08, grain: 6, saturation: 1.04, contrast: 1.03},
  },
  rednoir: {
    base: 'noir', label: 'Red noir',
    style: {palettes: [['#2a0707', '#efe6d8', '#e01e1e', '#c9a45c'], ['#1c0404', '#e5e5e5', '#d00000', '#8a8a8a']], sub: {ink: '#e8dfc9', dim: '#e8dfc9', hot: '#ff3b3b', out: '#000000'}, bokeh: '#d02020'},
    finish: {bloom: 0.32, grain: 5, saturation: 1.15, contrast: 1.12},
  },
};
export const LOOK_IDS = Object.keys(LOOKS);
export function resolveLook(id) { return typeof id === 'string' && Object.hasOwn(LOOKS, id) ? {id, ...LOOKS[id]} : null; }
