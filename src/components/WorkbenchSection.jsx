import React from 'react';

export function WorkbenchSection({
  className = '',
  titleId,
  title,
  meta,
  children
}) {
  return (
    <section className={className} aria-labelledby={titleId}>
      <div className="zone-header">
        <h2 className="zone-title" id={titleId}>
          {title}
        </h2>
        {meta != null && <span className="zone-meta">{meta}</span>}
      </div>
      {children}
    </section>
  );
}

export default WorkbenchSection;
