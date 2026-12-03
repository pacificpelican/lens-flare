import React from 'react';
import './LoadingScreen.css';

export const LoadingScreen: React.FC = () => (
  <div className="loading-screen" role="status" aria-live="polite">
    <div className="loading-shutter" aria-hidden="true">
      <img src="/images/lens-flare-logo-loading.png" alt="" width={80} height={80} decoding="async" className="loading-shutter-logo" />
      <span className="loading-shutter-iris" />
      <span className="loading-shutter-flash" />
    </div>
    <span className="loading-screen-text">Loading...</span>
  </div>
);
