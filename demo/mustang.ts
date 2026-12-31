/** The car the page starts with. It was split into panels by hand, so its sizes are written down here. */
import type { Sheet } from './art';

export const MUSTANG = {
  name: 'Ford Mustang GT (2015–2017)',
  file: './mustang.glb',
  panels: { Wrap_SideL: 'sideL', Wrap_SideR: 'sideR', Wrap_Hood: 'hood', Wrap_Roof: 'roof', Wrap_Trunk: 'trunk', Wrap_Front: 'front', Wrap_Rear: 'rear' },
  glass: (material: string) => /^Glass_|^Window$|RearWin|Windshield/.test(material),
  sheets: [
    { id: 'sideL', widthM: 4.784, heightM: 1.4, front: 'left' },
    { id: 'sideR', widthM: 4.784, heightM: 1.4, front: 'right' },
    { id: 'hood', widthM: 1.75, heightM: 2, front: 'left' },
    { id: 'roof', widthM: 1.4, heightM: 2, front: 'left' },
    { id: 'trunk', widthM: 0.95, heightM: 2, front: 'left' },
    { id: 'front', widthM: 2, heightM: 1.05, front: null },
    { id: 'rear', widthM: 2, heightM: 1.05, front: null },
  ] satisfies Sheet[] as Sheet[],
};
