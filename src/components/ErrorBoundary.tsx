import React from 'react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** Nome da área, ex.: "loja" ou "administração". */
  area?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

/**
 * Rede de segurança contra tela branca: se algum dado malformado quebrar
 * a renderização, mostra um aviso recuperável com botão de recarregar
 * em vez de deixar a página em branco.
 */
export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  declare props: ErrorBoundaryProps;
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error): void {
    console.error('Erro de renderização capturado:', error);
  }

  render(): React.ReactNode {
    if (!this.state.hasError) return this.props.children;
    return (
      <div
        style={{
          minHeight: '100dvh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px',
          fontFamily: 'system-ui, -apple-system, sans-serif',
          background: '#0B3D91',
          color: '#ffffff',
          textAlign: 'center',
          boxSizing: 'border-box',
        }}
      >
        <div style={{ maxWidth: '420px' }}>
          <h1 style={{ fontSize: '22px', margin: '0 0 12px' }}>
            Ops! Algo deu errado por aqui.
          </h1>
          <p style={{ fontSize: '15px', lineHeight: 1.5, margin: '0 0 24px', opacity: 0.9 }}>
            A {this.props.area || 'página'} encontrou um problema inesperado.
            Recarregue a página para continuar — seu carrinho e seus pedidos
            continuam salvos.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              background: '#f97316',
              color: '#ffffff',
              border: 'none',
              borderRadius: '10px',
              padding: '12px 28px',
              fontSize: '16px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Recarregar a página
          </button>
        </div>
      </div>
    );
  }
}
