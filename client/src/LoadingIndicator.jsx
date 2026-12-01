// From Uiverse.io by mobinkakei - https://uiverse.io/mobinkakei/pink-deer-76
// MIT License, Copyright (c) mobinkakei (Mobeen)
import "./LoadingIndicator.css";

function LoadingIndicator({ label = "Searching" }) {
  return (
    <div className="offaz-wifi-loader" role="status" aria-live="polite">
      <svg className="offaz-wifi-loader__circle-outer" viewBox="0 0 86 86" aria-hidden="true">
        <circle className="back" cx="43" cy="43" r="40" />
        <circle className="front" cx="43" cy="43" r="40" />
        <circle className="new" cx="43" cy="43" r="40" />
      </svg>
      <svg className="offaz-wifi-loader__circle-middle" viewBox="0 0 60 60" aria-hidden="true">
        <circle className="back" cx="30" cy="30" r="27" />
        <circle className="front" cx="30" cy="30" r="27" />
      </svg>
      <svg className="offaz-wifi-loader__circle-inner" viewBox="0 0 34 34" aria-hidden="true">
        <circle className="back" cx="17" cy="17" r="14" />
        <circle className="front" cx="17" cy="17" r="14" />
      </svg>
      <div className="offaz-wifi-loader__text" data-text={label} aria-hidden="true" />
      <span className="offaz-wifi-loader__accessible-text">{label}</span>
    </div>
  );
}

export default LoadingIndicator;
