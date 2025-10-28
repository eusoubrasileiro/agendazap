type businessType = 'salão' | 'barbearia' | 'quadra' | 'clínica' | 'estúdio';

export interface Service {
  id: string;
  businessId: string;
  name: string;
  duration: number; // in minutes
  price?: number;
  active: boolean;
}

export interface Business {
  id: string;
  name: string;
  businessType: businessType;
  //address: string;
  businessHours: {
    start: string;
    end: string;
    days: string[]; // e.g., ['segunda', 'terça', ...]
    launchBreak?: {
      start: string;
      end: string;
    };
  };
  services: Service[];  
  integrations: {
    googleCalendar: {
      connected: boolean;
      calendarId?: string;
      email?: string;
    };
  };
}

