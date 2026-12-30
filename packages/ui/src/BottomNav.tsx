import { Fragment, type ReactNode } from 'react';

export interface NavItem {
  id: string;
  label: string;
  href: string;
  icon?: ReactNode;
}

export interface NavLinkProps {
  href: string;
  className: string;
  'aria-current': 'page' | undefined;
  children: ReactNode;
}

export interface BottomNavProps {
  items: readonly NavItem[];
  activeId: string | undefined;
  /** Supplies the router's link. Defaults to a plain anchor. */
  renderLink?: (props: NavLinkProps) => ReactNode;
  label?: string;
}

const anchor = ({ children, ...props }: NavLinkProps) => <a {...props}>{children}</a>;

export function BottomNav({ items, activeId, renderLink = anchor, label = 'Main' }: BottomNavProps) {
  return (
    <nav className="spark-nav" aria-label={label}>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            {renderLink({
              href: item.href,
              className: 'spark-nav__item',
              'aria-current': item.id === activeId ? 'page' : undefined,
              children: (
                <Fragment>
                  {item.icon}
                  <span>{item.label}</span>
                </Fragment>
              ),
            })}
          </li>
        ))}
      </ul>
    </nav>
  );
}
