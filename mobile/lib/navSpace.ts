import { createContext, useContext } from "react";

// The bottom nav floats over the screen, so scrolling screens leave this much room at the end.
export const NavSpaceContext = createContext(0);
export const useNavSpace = () => useContext(NavSpaceContext);
