import type EdgeRaceElement from './EdgeRaceElement.ts';
import type NodeRaceElement from './NodeRaceElement.ts';

/** The graph element a lifecycle write race is on (#1096). */
export type RaceElement = NodeRaceElement | EdgeRaceElement;
