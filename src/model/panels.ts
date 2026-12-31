/** The flat panels a car is split into. A place on a panel's canvas is a real place on the car, in metres. */
export type PanelId = 'sideL' | 'sideR' | 'hood' | 'roof' | 'trunk' | 'front' | 'rear' | 'rearWin' | 'windshield';
/** Which way an edge of the canvas points on the car: its front or rear, its own left or right, up or down. */
export type EdgeDir = 'front' | 'rear' | 'left' | 'right' | 'up' | 'down';

export interface PanelEdges {
  left: EdgeDir;
  right: EdgeDir;
  top: EdgeDir;
  bottom: EdgeDir;
}

export interface Panel {
  id: PanelId;
  /** The name of its material in the split model. */
  material: string;
  widthM: number;
  heightM: number;
  edges: PanelEdges;
  /** The matching panel on the other side. */
  mirrorOf?: PanelId;
  /** A window. */
  glass?: boolean;
  /** Side panels: the material of the side windows above them, and the windows' lower edge in panel metres. */
  glassMaterial?: string;
  windowLineM?: [number, number][];
}

/** Who made a model, as far as its file says. */
export interface ModelCredit {
  title: string;
  author: string;
  license: string;
  url: string;
}
