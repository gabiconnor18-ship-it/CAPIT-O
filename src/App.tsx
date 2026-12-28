import React, { useState, useEffect } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { CustomerHeader } from './components/CustomerHeader';
import { CustomerHome } from './components/CustomerHome';
import { ProductDetailModal } from './components/ProductDetailModal';
import { CustomerCart } from './components/CustomerCart';
import { CustomerProfile } from './components/CustomerProfile';
import { ExtraFeatures } from './components/ExtraFeatures';
import { Product } from './types';
import { 
  Smartphone, Monitor, ShieldCheck, UserCheck, LogIn, Lock, 
  HelpCircle, MessageCircle, ShoppingBag, Sparkles, AlertCircle, Gift,
  X, Mail, User, Eye, EyeOff
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

function AppContent() {
  const { 
    activeTheme, 
    products, 
    user, 
    addNotification,
    isLogged,
    authConfigured,
    loginCustomer,
    registerCustomer,
    logoutCustomer
  } = useApp();

  // Active customer navigation sub-screen: 'home' | 'cart' | 'profile'
  const [customerScreen, setCustomerScreen] = useState<'home' | 'cart' | 'profile'>('home');
  
  // Simulated device view for customer: 'mobile' | 'web'
  const [deviceView, setDeviceView] = useState<'mobile' | 'web'>('web');

  // Search and filter state passed to Home catalog
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("Todos");

  // Selected product for detailed modal popup overlay
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);

  // Active resource view for ExtraFeatures overlay (school_list, gift_list, scanner, chat)
  const [activeExtra, setActiveExtra] = useState<'school_list' | 'gift_list' | 'scanner' | 'chat' | null>(null);

  // Auth/Login simulator overlay visibility
  const [showLoginModal, setShowLoginModal] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authName, setAuthName] = useState("");
  const [authPhone, setAuthPhone] = useState("");
  const [authError, setAuthError] = useState("");
  const [authInfo, setAuthInfo] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  // Acesso separado: cliente (entrar/cadastrar) x administração (só login admin)
  const [authAudience, setAuthAudience] = useState<'customer' | 'admin'>('customer');
  const [showPassword, setShowPassword] = useState(false);
  const [profileInitialTab, setProfileInitialTab] = useState<'history' | 'admin'>('history');

  const isAdminAccess = authAudience === 'admin';
  // Contraste garantido nos dois temas (fundo e texto sempre opostos).
  const authInputClass = "auth-input w-full bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 pl-10 pr-4 py-2 rounded-2xl text-sm font-medium text-gray-900 dark:text-gray-50 placeholder:text-gray-500 dark:placeholder:text-gray-400 caret-blue-700 dark:caret-amber-300 outline-none focus:ring-2 focus:ring-blue-500/30 dark:focus:ring-amber-400/40 focus:border-blue-500 dark:focus:border-amber-400 transition-all";
  const authLabelClass = "text-[10px] uppercase font-extrabold text-gray-600 dark:text-gray-300 tracking-wider";

  const closeAuthModal = () => {
    setShowLoginModal(false);
    setShowPassword(false);
    setAuthError("");
    setAuthInfo("");
  };

  const switchAuthAudience = (audience: 'customer' | 'admin') => {
    setAuthAudience(audience);
    setAuthMode('login');
    setShowPassword(false);
    setAuthError("");
    setAuthInfo("");
  };

  // LGPD Consent state
  const [lgpdAccepted, setLgpdAccepted] = useState(() => {
    return localStorage.getItem('capi_lgpd_accepted') === 'true';
  });

  // Dynamic Clock inside mobile simulator status bar
  const [simTime, setSimTime] = useState("");
  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setSimTime(now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    };
    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, []);

  const handleSearch = (term: string) => {
    setSearchTerm(term);
    setSelectedCategory("Todos");
    setCustomerScreen('home');
  };

  const handleSelectCategory = (cat: string) => {
    setSelectedCategory(cat);
    setSearchTerm("");
    setCustomerScreen('home');
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError("");
    setAuthInfo("");
    if (!authConfigured) {
      setAuthError("Login indisponível: Supabase não configurado neste ambiente. Você está em modo vitrine.");
      return;
    }
    if (!authEmail.trim() || !authPassword) {
      setAuthError("E-mail e senha são obrigatórios.");
      return;
    }
    setAuthBusy(true);
    try {
      if (isAdminAccess) {
        const result = await loginCustomer(authEmail.trim(), authPassword);
        if (!result.isAdmin) {
          await logoutCustomer();
          setAuthPassword("");
          setAuthError("Esta conta não tem acesso de administração.");
          return;
        }
        setProfileInitialTab('admin');
        setCustomerScreen('profile');
      } else if (authMode === 'login') {
        await loginCustomer(authEmail.trim(), authPassword);
        setProfileInitialTab('history');
      } else {
        if (!authName.trim()) {
          setAuthError("Nome, e-mail e senha são obrigatórios.");
          return;
        }
        const result = await registerCustomer(authName.trim(), authEmail.trim(), authPassword, authPhone.trim());
        if (result.needsEmailConfirmation) {
          setAuthInfo("Cadastro criado! Confirme seu e-mail (verifique a caixa de entrada) para poder entrar.");
          setAuthPassword("");
          return;
        }
      }
      closeAuthModal();
      setAuthEmail("");
      setAuthPassword("");
      setAuthName("");
      setAuthPhone("");
    } catch (err: any) {
      setAuthError(err.message || "Erro ao efetuar autenticação.");
    } finally {
      setAuthBusy(false);
    }
  };

  const acceptLgpd = () => {
    localStorage.setItem('capi_lgpd_accepted', 'true');
    setLgpdAccepted(true);
  };

  return (
    <div className={`min-h-screen transition-colors duration-300 ${activeTheme === 'dark' ? 'dark bg-gray-950 text-white' : 'bg-gray-100 text-gray-800'}`}>
      
      {/* CORE WORKSPACE ENTRY POINT */}
      <main className="w-full">
        <AnimatePresence mode="wait">
          {/* RENDERING THE CUSTOMER EXPERIENCE (RESPONSIVE FULL-SCREEN E-COMMERCE WEBSITE) */}
          <motion.div
            key="customer-workspace"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="w-full"
          >
            <div className="bg-gray-50 dark:bg-gray-900 min-h-screen flex flex-col" id="web-desktop-container">
              <CustomerHeader 
                onSearch={handleSearch}
                onSelectProduct={(p) => setSelectedProduct(p)}
                onNavigateToCart={() => setCustomerScreen('cart')}
                onNavigateToProfile={() => {
                  if (isLogged) {
                    setCustomerScreen('profile');
                  } else {
                    setShowLoginModal(true);
                  }
                }}
                onNavigateToHome={() => setCustomerScreen('home')}
                onOpenChat={() => setActiveExtra('chat')}
                onOpenSchoolList={() => setActiveExtra('school_list')}
                onOpenScanner={() => setActiveExtra('scanner')}
              />

              {!authConfigured && (
                <div className="bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 text-[11px] font-bold text-center px-4 py-2 border-b border-amber-200 dark:border-amber-900">
                  Modo vitrine: login e área do cliente indisponíveis neste ambiente (Supabase não configurado). Você pode navegar pelo catálogo normalmente.
                </div>
              )}

              {/* Main Web dashboard content area */}
              <div className="max-w-7xl mx-auto px-4 py-6 flex-1 w-full text-left">
                <div className="space-y-4">
                  {customerScreen === 'home' && (
                    <CustomerHome 
                      onSelectProduct={(p) => setSelectedProduct(p)}
                      selectedCategory={selectedCategory}
                      onSelectCategory={handleSelectCategory}
                      searchTerm={searchTerm}
                      onOpenChat={() => setActiveExtra('chat')}
                      onOpenSchoolList={() => setActiveExtra('school_list')}
                    />
                  )}
                  {customerScreen === 'cart' && (
                    <CustomerCart 
                      onBackToShopping={() => setCustomerScreen('home')}
                      onNavigateToProfile={() => setCustomerScreen('profile')}
                    />
                  )}
                  {customerScreen === 'profile' && (
                    <CustomerProfile key={profileInitialTab} initialTab={profileInitialTab} />
                  )}
                </div>
              </div>

              {/* Web Desk persistent floating helper tray */}
              <div className="fixed bottom-6 left-6 z-40 hidden md:flex items-center gap-2">
                <button 
                  onClick={() => setActiveExtra('chat')}
                  className="bg-blue-700 hover:bg-blue-800 text-white px-4 py-3 rounded-xl shadow-lg border border-blue-600 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer transition-all hover:scale-105"
                >
                  <MessageCircle className="w-4 h-4 animate-bounce" />
                  Atendimento Online Chat
                </button>
                <button 
                  onClick={() => setActiveExtra('gift_list')}
                  className="bg-white dark:bg-gray-800 dark:text-white hover:bg-gray-50 border border-gray-200 dark:border-gray-700 text-gray-700 px-4 py-3 rounded-xl shadow-lg font-extrabold text-xs flex items-center gap-1.5 cursor-pointer transition-all"
                >
                  <Gift className="w-4 h-4" />
                  Lista de Presentes
                </button>
              </div>
            </div>
          </motion.div>
        </AnimatePresence>
      </main>

      {/* OVERLAY POPUP MODAL 1: PRODUCT DETAILED PAGE */}
      <AnimatePresence>
        {selectedProduct && (
          <ProductDetailModal 
            product={selectedProduct}
            onClose={() => setSelectedProduct(null)}
            onSelectProduct={(p) => setSelectedProduct(p)}
          />
        )}
      </AnimatePresence>

      {/* OVERLAY POPUP MODAL 2: EXTENDED EXTRA UTILITY SUITES (SchoolList, GiftList, Scanner, Chat) */}
      <AnimatePresence>
        {activeExtra && (
          <ExtraFeatures 
            activeView={activeExtra}
            onClose={() => setActiveExtra(null)}
            onSelectProduct={(p) => setSelectedProduct(p)}
          />
        )}
      </AnimatePresence>

      {/* OVERLAY POPUP MODAL 3: REAL TIME DATABASE AUTHENTICATION & REGISTRATION FORM */}
      <AnimatePresence>
        {showLoginModal && (
          <div className="fixed inset-0 z-55 overflow-y-auto flex items-center justify-center p-3 bg-black/60 backdrop-blur-md">
            <div className="fixed inset-0 transition-opacity bg-slate-900/40" onClick={closeAuthModal} />
            
            <motion.div 
              initial={{ opacity: 0, scale: 0.93, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.93, y: 20 }}
              className={`w-full max-w-sm rounded-3xl shadow-2xl overflow-hidden border p-6 space-y-4 relative text-center ${isAdminAccess ? 'bg-amber-50 dark:bg-gray-950 border-amber-300 dark:border-amber-500/50' : 'bg-white dark:bg-gray-900 border-gray-200 dark:border-gray-700'}`}
            >
              {/* Close Button */}
              <button 
                onClick={closeAuthModal}
                className="absolute top-4 right-4 text-gray-500 hover:text-gray-700 dark:text-gray-300 dark:hover:text-white transition-colors p-1 rounded-full hover:bg-gray-100 dark:hover:bg-gray-800 cursor-pointer z-10"
                id="close-auth-modal"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>

              {/* Escolha do tipo de acesso: cliente x administração */}
              <div className="grid grid-cols-2 p-1 bg-gray-100 dark:bg-gray-800 rounded-2xl text-xs font-bold gap-1" role="tablist" aria-label="Tipo de acesso">
                <button
                  type="button"
                  onClick={() => switchAuthAudience('customer')}
                  className={`py-2 rounded-xl transition-all cursor-pointer text-center flex items-center justify-center gap-1.5 ${
                    !isAdminAccess
                      ? 'bg-white dark:bg-gray-700 text-blue-700 dark:text-white shadow-xs'
                      : 'text-gray-600 hover:text-gray-800 dark:text-gray-300 dark:hover:text-white'
                  }`}
                >
                  <User className="w-3.5 h-3.5" /> Cliente
                </button>
                <button
                  type="button"
                  onClick={() => switchAuthAudience('admin')}
                  className={`py-2 rounded-xl transition-all cursor-pointer text-center flex items-center justify-center gap-1.5 ${
                    isAdminAccess
                      ? 'bg-amber-400 text-slate-900 shadow-xs'
                      : 'text-gray-600 hover:text-gray-800 dark:text-gray-300 dark:hover:text-white'
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5" /> Administração
                </button>
              </div>

              <div className="space-y-2">
                <div className={`mx-auto w-12 h-12 rounded-full flex items-center justify-center border ${isAdminAccess ? 'bg-amber-100 dark:bg-amber-950/60 border-amber-300 dark:border-amber-500/50' : 'bg-blue-50 dark:bg-blue-950/40 border-blue-100 dark:border-blue-900/40'}`}>
                  {isAdminAccess ? (
                    <ShieldCheck className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                  ) : authMode === 'login' ? (
                    <LogIn className="w-5 h-5 text-blue-700 dark:text-blue-400" />
                  ) : (
                    <UserCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                  )}
                </div>
                <div>
                  <h3 className="text-base font-black text-gray-900 dark:text-white tracking-tight">
                    {isAdminAccess ? 'Acesso da Administração' : authMode === 'login' ? 'Entrar no Portal' : 'Criar Nova Conta'}
                  </h3>
                  <p className="text-[11px] text-gray-600 dark:text-gray-300 mt-1">
                    {isAdminAccess
                      ? "Área restrita da equipe. Entre com a conta de administrador da loja."
                      : authMode === 'login'
                        ? "Acesse seu perfil de cliente para gerenciar cashbacks e ver pedidos."
                        : "Crie sua conta hoje para acumular cashbacks e descontos exclusivos."}
                  </p>
                </div>
              </div>

              {/* Mode switching tabs (só cliente; administração é só login) */}
              {!isAdminAccess && (
              <div className="grid grid-cols-2 p-1 bg-gray-100 dark:bg-gray-800 rounded-2xl text-xs font-bold gap-1">
                <button
                  type="button"
                  onClick={() => { setAuthMode('login'); setAuthError(""); }}
                  className={`py-2 rounded-xl transition-all cursor-pointer text-center ${
                    authMode === 'login' 
                      ? 'bg-white dark:bg-gray-700 text-blue-700 dark:text-white shadow-xs' 
                      : 'text-gray-600 hover:text-gray-800 dark:text-gray-300 dark:hover:text-white'
                  }`}
                >
                  Entrar
                </button>
                <button
                  type="button"
                  onClick={() => { setAuthMode('register'); setAuthError(""); }}
                  className={`py-2 rounded-xl transition-all cursor-pointer text-center ${
                    authMode === 'register' 
                      ? 'bg-white dark:bg-gray-700 text-blue-700 dark:text-white shadow-xs' 
                      : 'text-gray-600 hover:text-gray-800 dark:text-gray-300 dark:hover:text-white'
                  }`}
                >
                  Cadastrar
                </button>
              </div>
              )}

              {/* Error messages if any */}
              {authError && (
                <div className="p-3 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 rounded-2xl text-[10px] font-bold text-left flex items-start gap-2 border border-red-200 dark:border-red-900">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{authError}</span>
                </div>
              )}

              {authInfo && (
                <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 rounded-2xl text-[10px] font-bold text-left flex items-start gap-2 border border-emerald-200 dark:border-emerald-900">
                  <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{authInfo}</span>
                </div>
              )}

              {!authConfigured && (
                <div className="p-3 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 rounded-2xl text-[10px] font-bold text-left flex items-start gap-2 border border-amber-200 dark:border-amber-900">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>Login indisponível: o Supabase não está configurado neste ambiente. O app está em modo vitrine (somente catálogo).</span>
                </div>
              )}

              {/* Main inputs */}
              <form onSubmit={handleAuthSubmit} className="space-y-3 text-left">
                {!isAdminAccess && authMode === 'register' && (
                  <>
                    <div className="space-y-1">
                      <label className={authLabelClass}>Nome Completo</label>
                      <div className="relative">
                        <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500 dark:text-gray-400" />
                        <input
                          type="text"
                          required
                          placeholder="Digite seu nome"
                          autoComplete="name"
                          value={authName}
                          onChange={(e) => setAuthName(e.target.value)}
                          className={authInputClass}
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className={authLabelClass}>Telefone / WhatsApp</label>
                      <div className="relative">
                        <Smartphone className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500 dark:text-gray-400" />
                        <input
                          type="text"
                          placeholder="(11) 98122-4321"
                          autoComplete="tel"
                          value={authPhone}
                          onChange={(e) => setAuthPhone(e.target.value)}
                          className={authInputClass}
                        />
                      </div>
                    </div>
                  </>
                )}

                <div className="space-y-1">
                  <label className={authLabelClass}>Endereço de E-mail</label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500 dark:text-gray-400" />
                    <input
                      type="email"
                      required
                      placeholder="seu.email@exemplo.com"
                      autoComplete="email"
                      value={authEmail}
                      onChange={(e) => setAuthEmail(e.target.value)}
                      className={authInputClass}
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className={authLabelClass}>Senha de Acesso</label>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500 dark:text-gray-400" />
                    <input
                      type={showPassword ? "text" : "password"}
                      required
                      placeholder="Sua senha secreta"
                      autoComplete={authMode === 'register' && !isAdminAccess ? "new-password" : "current-password"}
                      value={authPassword}
                      onChange={(e) => setAuthPassword(e.target.value)}
                      className={`${authInputClass} pr-11`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(prev => !prev)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors cursor-pointer"
                      aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                      title={showPassword ? "Ocultar senha" : "Mostrar senha"}
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={!authConfigured || authBusy}
                  className={`w-full font-extrabold py-2.5 rounded-2xl text-xs shadow-md transition-all mt-4 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${isAdminAccess ? 'bg-gradient-to-r from-amber-400 to-amber-500 text-slate-900 shadow-amber-500/20' : 'bg-gradient-to-r from-blue-700 to-blue-600 text-white shadow-blue-500/10'}`}
                >
                  {!authConfigured
                    ? "Login indisponível (modo vitrine)"
                    : authBusy
                      ? "Aguarde..."
                      : isAdminAccess ? "Acessar Administração" : authMode === 'login' ? "Acessar Minha Conta" : "Criar Conta"}
                </button>
              </form>

              {!isAdminAccess && authMode !== 'register' && (
                <>
                  <div className="relative py-2 select-none">
                    <div className="absolute inset-0 flex items-center"><div className="w-full border-t border-gray-150 dark:border-gray-800" /></div>
                    <span className="relative bg-white dark:bg-gray-900 px-3 text-[9px] text-gray-500 dark:text-gray-400 font-extrabold uppercase tracking-wide">Ou acessar com</span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled
                      title="Login social em breve"
                      className="flex items-center justify-center gap-1 py-2 px-1 border border-gray-200 dark:border-gray-700 rounded-2xl text-[10px] font-bold dark:text-white opacity-50 cursor-not-allowed"
                    >
                      <span className="text-xs">🌐</span>
                      <span className="ml-1 text-[9px]">Google (em breve)</span>
                    </button>
                    <button
                      type="button"
                      disabled
                      title="Login social em breve"
                      className="flex items-center justify-center gap-1 py-2 px-1 border border-gray-200 dark:border-gray-700 rounded-2xl text-[10px] font-bold dark:text-white opacity-50 cursor-not-allowed"
                    >
                      <span className="text-xs">🍎</span>
                      <span className="ml-1 text-[9px]">Apple (em breve)</span>
                    </button>
                  </div>
                </>
              )}

              <div className="text-[9px] text-gray-500 dark:text-gray-400 pt-2 flex justify-center items-center gap-1 border-t border-gray-100 dark:border-gray-800/80">
                <ShieldCheck className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                <span>Navegação criptografada de alta segurança ativa (TLS 1.3).</span>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* LGPD GENERAL CONSENT BAR BANNER */}
      <AnimatePresence>
        {!lgpdAccepted && (
          <motion.div 
            initial={{ opacity: 0, y: 50 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 50 }}
            className="fixed bottom-4 left-4 right-4 md:right-auto md:max-w-md bg-slate-900 text-white p-4 rounded-2xl shadow-2xl border border-slate-800 z-50 text-left flex flex-col sm:flex-row items-center gap-3"
          >
            <div className="flex-1 space-y-1">
              <p className="text-xs font-black flex items-center gap-1 text-amber-300">
                <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
                CONCORDÂNCIA LGPD ASSEGURADA 🛡️
              </p>
              <p className="text-[10px] text-slate-300 leading-snug">
                Nós da Capitão Embalagens usamos cookies funcionais para personalizar sua experiência de compra, calcular cashbacks acumulados e processar transações de forma segura. Ao continuar, você concorda com nossos termos.
              </p>
            </div>
            <button 
              onClick={acceptLgpd}
              className="bg-amber-400 hover:bg-amber-300 text-blue-950 font-black text-[10px] px-3.5 py-2 rounded-xl cursor-pointer shrink-0 transition-colors uppercase"
            >
              Concordar
            </button>
          </motion.div>
        )}
      </AnimatePresence>

    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <AppContent />
    </AppProvider>
  );
}
