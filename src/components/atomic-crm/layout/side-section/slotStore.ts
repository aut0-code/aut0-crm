import { useSyncExternalStore } from "react";

let currentSlot: HTMLElement | null = null;
const listeners = new Set<() => void>();

const setSlot = (node: HTMLElement | null) => {
  currentSlot = node;
  listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = () => currentSlot;

export const slotRef = (node: HTMLElement | null) => {
  setSlot(node);

  return () => {
    if (currentSlot === node) setSlot(null);
  };
};

export const useSideSectionSlot = () =>
  useSyncExternalStore(subscribe, getSnapshot);
