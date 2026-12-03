import type { RunwayLook } from "./runway-lookbook";

/**
 * PLACEHOLDER looks for <RunwayLookbook>, exactly as in the owner's brief (docs/runway-lookbook.md demo).
 * To be replaced with The Alpha Hood's own cut-out looks and real products (prices via lib/format, from the server).
 *
 * Images: free Unsplash photos (unsplash.com/license), backgrounds removed; extracted from the brief's inline WebP to
 * public/demo/lookbook/. Photo IDs: 1612336307429-8a898d10e223, 1785927926283-f0a6093a52b6,
 * 1784139021751-b70559d989a4, 1621525157051-ecf5241693bf, 1721182420935-29bfb69dd26c, 1785698549435-af3c955536c0.
 */
const src = (n: number) => `/demo/lookbook/look-${n}.webp`;

export const DEMO_RUNWAY_LOOKS: RunwayLook[] = [
  {
    src: src(1),
    alt: "Red draped crepe gown with a high slit",
    products: [
      { name: "Draped Crepe Column Gown", price: "$3,450", crop: { top: 0, bottom: 0.62 } },
      { name: "Draped Crepe Train", price: "$1,120", crop: { top: 0.48, bottom: 1.0 } },
    ],
  },
  {
    src: src(2),
    alt: "Olive sculpted peplum dress",
    products: [
      { name: "Sculpted Peplum Midi Dress", price: "$2,180", crop: { top: 0, bottom: 0.7 } },
      { name: "Ankle-Wrap Leather Sandal", price: "$740", crop: { top: 0.48, bottom: 1.0 } },
    ],
  },
  {
    src: src(3),
    alt: "Black strapless jersey maxi dress",
    products: [
      { name: "Strapless Jersey Maxi", price: "$1,290", crop: { top: 0, bottom: 0.62 } },
      { name: "Fine-Strap Sandal", price: "$620", crop: { top: 0.48, bottom: 1.0 } },
    ],
  },
  {
    src: src(4),
    alt: "Blush knit over wide denim",
    products: [
      { name: "Draped Cotton Overshirt", price: "$480", crop: { top: 0, bottom: 0.5 } },
      { name: "Wide Rigid Denim", price: "$390", crop: { top: 0.48, bottom: 1.0 } },
    ],
  },
  {
    src: src(5),
    alt: "Red puff-sleeve belted mini dress",
    products: [
      { name: "Puff-Sleeve Belted Mini", price: "$1,650", crop: { top: 0, bottom: 0.6 } },
      { name: "Platform Leather Pump", price: "$710", crop: { top: 0.48, bottom: 1.0 } },
    ],
  },
  {
    src: src(6),
    alt: "Marbled print mesh gown",
    products: [
      { name: "Marbled Mesh Gown", price: "$1,980", crop: { top: 0, bottom: 0.6 } },
      { name: "Marbled Mesh Skirt", price: "$860", crop: { top: 0.48, bottom: 1.0 } },
    ],
  },
];
