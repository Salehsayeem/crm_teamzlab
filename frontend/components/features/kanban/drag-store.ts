"use client";

import { create } from "zustand";
import {
  initialDragState,
  reduceDrag,
  type DragEvent,
  type DragState,
} from "./drag-machine";

/**
 * The drag state rides the P3.9 zustand store (04_TRD §1: "Zustand: theme,
 * drag state — nothing else"; zero-dep ruling). The store is a thin holder:
 * all transitions come from the pure drag machine; the board host dispatches
 * DOM-derived events and hit-tests zones, the machine owns the transitions.
 */

export const createDragStore = () =>
  create<DragState & { dispatch: (event: DragEvent) => void }>()((set) => ({
    ...initialDragState(),
    dispatch: (event) => set((state) => reduceDrag(state, event)),
  }));

export const useDragStore = createDragStore();
