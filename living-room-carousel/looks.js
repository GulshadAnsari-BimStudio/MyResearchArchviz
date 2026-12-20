// Shared list of looks. "original" is the untouched Blender render.
window.LOOKS = [
  { id: 'A', name: 'Clean Editorial',     note: 'Balanced and natural, true to the design' },
  { id: 'B', name: 'Bright & Airy',       note: 'Light, fresh daytime feel' },
  { id: 'C', name: 'Warm Evening Moody',  note: 'Cosy, deeper shadows, amber tones' },
  { id: 'D', name: 'Golden Luxury',       note: 'Rich walnut and brass, premium' },
  { id: 'E', name: 'Nordic Minimal',      note: 'Cool, calm and muted' },
];
window.ORIGINAL = { id: 'original', name: 'Original render', note: 'Straight from Blender, no grading' };
window.imgPath = (id, file) => `img/${id}/${file}`;
