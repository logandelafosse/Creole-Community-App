/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./app/**/*.{ts,tsx}', './src/**/*.{ts,tsx}', '../../packages/*/src/**/*.{ts,tsx}'],
  presets: [require('nativewind/preset'), require('../../packages/ui/tailwind.config.js')],
};
