import { createContext, useContext, useEffect, useState } from "react"

type Theme = "dark" | "light" | "system"

type ThemeProviderProps = {
  children: React.ReactNode
  defaultTheme?: Theme
  storageKey?: string
}

type ThemeProviderState = {
  theme: Theme
  setTheme: (theme: Theme) => void
}

const initialState: ThemeProviderState = {
  theme: "system",
  setTheme: () => null,
}

const ThemeProviderContext = createContext<ThemeProviderState>(initialState)

export function ThemeProvider({
  children,
  defaultTheme = "system",
  storageKey = "vite-ui-theme",
  ...props
}: ThemeProviderProps) {
  const [theme, setTheme] = useState<Theme>(
    () => (localStorage.getItem(storageKey) as Theme) || defaultTheme
  )
  const [isInitialized, setIsInitialized] = useState(false)

  // Apply theme on mount and when theme changes
  useEffect(() => {
    const root = window.document.documentElement

    // Determine the actual theme to apply
    const currentTheme = theme === "system" 
      ? window.matchMedia("(prefers-color-scheme: dark)").matches 
        ? "dark" 
        : "light"
      : theme

    // Add transition class BEFORE changing theme to prevent flicker
    if (isInitialized) {
      root.classList.add("theme-transition")
    }
    
    // Use requestAnimationFrame to ensure the transition class is applied before theme change
    requestAnimationFrame(() => {
      // Remove old theme classes
      root.classList.remove("light", "dark")
      
      // Add new theme class
      root.classList.add(currentTheme)
      
      // Update data-theme attribute for backward compatibility
      root.setAttribute("data-theme", currentTheme)
      
      // Store in localStorage
      localStorage.setItem(storageKey, theme)
    })

    // Remove transition class after animation completes
    let timeout: NodeJS.Timeout
    if (isInitialized) {
      // Slightly longer timeout to ensure transition completes (300ms + buffer)
      timeout = setTimeout(() => {
        root.classList.remove("theme-transition")
      }, 400)
    }

    return () => {
      if (timeout) clearTimeout(timeout)
    }
  }, [theme, storageKey, isInitialized])

  // Mark as initialized after first render
  useEffect(() => {
    setIsInitialized(true)
  }, [])

  const value = {
    theme,
    setTheme: (newTheme: Theme) => {
      localStorage.setItem(storageKey, newTheme)
      // Mark that user has manually set their theme (prevents admin settings override)
      localStorage.setItem("stacklens-theme-manually-set", "true")
      setTheme(newTheme)
    },
  }

  return (
    <ThemeProviderContext.Provider {...props} value={value}>
      {children}
    </ThemeProviderContext.Provider>
  )
}

export const useTheme = () => {
  const context = useContext(ThemeProviderContext)

  if (context === undefined)
    throw new Error("useTheme must be used within a ThemeProvider")

  return context
}
