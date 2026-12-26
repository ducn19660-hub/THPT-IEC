/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        paper: {
          DEFAULT: '#F7F4EE',
          sidebar: '#EFEAE0',
          card: '#FDFBF7',
          raised: '#EFE9DF',
          hover: '#E8E1D5',
        },
        ink: {
          DEFAULT: '#1F1B16',
          secondary: '#5E554A',
          muted: '#766D61',
        },
        accent: {
          DEFAULT: '#1B4D3E',
          hover: '#143B2F',
          soft: '#E7EFEA',
        },
        semantic: {
          correct: '#166534',
          'correct-soft': '#EAF3EC',
          wrong: '#B91C1C',
          'wrong-soft': '#F9ECEC',
          flag: '#9A5B13',
          'flag-soft': '#F7EFE2',
        },
      },
      fontFamily: {
        sans: ['"Be Vietnam Pro"', 'system-ui', '-apple-system', 'sans-serif'],
        serif: ['"Newsreader"', 'Georgia', 'serif'],
        mono: ['"IBM Plex Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      boxShadow: {
        paper: '0 1px 2px rgba(31, 27, 22, 0.05)',
        float: '0 8px 24px rgba(31, 27, 22, 0.07)',
      },
      transitionTimingFunction: {
        out: 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
    },
  },
  plugins: [],
};
