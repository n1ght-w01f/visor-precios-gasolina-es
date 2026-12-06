/**
 * ⚠️ VISUAL STYLE MANIFEST
 * =====================================================
 * Every .css file inside this "css/" folder is a complete
 * interface style (it must define ALL the classes used by
 * the app; take the closest one as a base and copy it).
 *
 * To add a new style, do 2 things:
 *   1. Copy an existing CSS into this folder (e.g. "midi.css")
 *      and tweak it to your taste.
 *   2. Add a line below:
 *        { id: 'midi', name: 'My Style', file: 'midi.css' },
 *
 * The first entry in the list is used by default if the visitor
 * has not chosen any style yet. The style choice and the
 * dark/light mode are saved in the browser (localStorage).
 *
 * Note: this is a static file — there is no reliable way to list
 * the folder contents on its own: this manifest is the official list.
 */

window.AVAILABLE_THEMES = [
  { id: 'default',   name: 'Dark Classic',  file: 'default.css' },
  { id: 'editorial', name: 'Paper Route',   file: 'editorial.css' }
  // , { id: 'mitema', name: 'My Theme', file: 'mitema.css' }
];
