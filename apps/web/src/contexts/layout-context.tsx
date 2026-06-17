import {
  createContext,
  useContext,
  useState,
  useEffect,
  ReactNode,
} from "react";

type LayoutType = "sidebar" | "topnav";

interface LayoutContextType {
  layoutType: LayoutType;
  setLayoutType: (type: LayoutType) => void;
}

const LayoutContext = createContext<LayoutContextType | undefined>(undefined);

export function useLayout() {
  const context = useContext(LayoutContext);
  if (!context) {
    throw new Error("useLayout must be used within a LayoutProvider");
  }
  return context;
}

interface LayoutProviderProps {
  children: ReactNode;
}

export function LayoutProvider({ children }: LayoutProviderProps) {
  const [layoutType, setLayoutTypeInternal] = useState<LayoutType>(() => {
    const saved = localStorage.getItem("stacklens-layout-type");
    return (saved as LayoutType) || "topnav";
  });

  // Wrapper for setLayoutType that marks when user manually changes layout
  const setLayoutType = (type: LayoutType) => {
    setLayoutTypeInternal(type);
    localStorage.setItem("stacklens-layout-type", type);
    // Mark that user has manually set the layout
    localStorage.setItem("stacklens-layout-manually-set", "true");
  };

  useEffect(() => {
    localStorage.setItem("stacklens-layout-type", layoutType);
  }, [layoutType]);

  return (
    <LayoutContext.Provider value={{ layoutType, setLayoutType }}>
      {children}
    </LayoutContext.Provider>
  );
}
