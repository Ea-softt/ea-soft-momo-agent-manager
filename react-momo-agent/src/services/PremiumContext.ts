import { createContext, useContext } from 'react';

// Missing, expired or unconfirmed entitlement permits deposits only.
export const PremiumContext = createContext(false);
export const usePremiumActive = () => useContext(PremiumContext);
