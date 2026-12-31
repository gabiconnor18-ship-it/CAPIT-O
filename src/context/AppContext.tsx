import React, { createContext, useContext, useState, useEffect, useMemo, useRef } from 'react';
import {
  Product,
  CartItem,
  Order,
  Coupon,
  User,
  DeliveryAddress,
  Notification,
  ChatMessage,
  SchoolListItem,
  GiftListItem,
  ShippingBannerSettings,
  DEFAULT_SHIPPING_BANNER,
  HolidayNotice,
  StoreStatus,
  DEFAULT_STORE_STATUS,
  DeliveryOption,
  DEFAULT_DELIVERY_OPTIONS,
  INITIAL_USER,
  INITIAL_SCHOOL_LIST,
  INITIAL_GIFT_LIST
} from '../types';
import {
  clientGetProducts,
  clientGetOrders,
  clientGetOrder,
  clientAddReview,
  clientAddOrder,
  clientCreateManualOrder,
  ManualOrderPayload,
  clientUpdateOrderStatus,
  clientCancelOrder,
  clientAssignOrderCourier,
  clientUploadPixReceipt,
  clientConfirmPixPayment,
  clientUpdateCustomerProfile,
  isSupabaseConfigured,
  authSignIn,
  authSignUp,
  authSignOut,
  authGetSession,
  authOnSessionChange,
  checkStaffRole,
  StaffRole,
  fetchUserProfile,
  clientAddProduct,
  clientUpdateProduct,
  clientDeleteProduct,
  clientValidateCoupon,
  clientGetCoupons,
  clientCreateCoupon,
  clientUpdateCoupon,
  clientDeleteCoupon,
  clientGetChatHistory,
  clientGetStoreSettings,
  ChatApiMessage
} from '../supabase';
import { STORE_WHATSAPP_MESSAGE, STORE_WHATSAPP_NUMBER } from '../storeContact';

/** Chave de idempotência por tentativa (retry reusa a mesma). */
const newIdempotencyKey = (): string =>
  (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
    ? crypto.randomUUID()
    : `key-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;

/**
 * Chave de idempotência estável do checkout: derivada da "geração" do
 * carrinho + conteúdo da compra. O mesmo carrinho finalizado em duas abas
 * gera a MESMA chave (o servidor devolve o pedido já criado, sem duplicar);
 * depois que o carrinho é limpo a geração avança e uma compra nova, mesmo
 * com itens iguais, gera chave nova.
 */
const checkoutIdempotencyKey = (generation: number, fingerprint: string): string => {
  const input = `${generation}|${fingerprint}`;
  let out = '';
  for (let seed = 0; seed < 4; seed++) {
    let hash = 0x811c9dc5 ^ (seed * 0x9e3779b9);
    for (let i = 0; i < input.length; i++) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    out += (hash >>> 0).toString(16).padStart(8, '0');
  }
  return `checkout-${out}`;
};

const readCartGeneration = (): number => {
  try {
    const value = Number(localStorage.getItem('capi_cart_gen'));
    return Number.isInteger(value) && value > 0 ? value : 1;
  } catch {
    return 1;
  }
};

interface AppContextType {
  products: Product[];
  cart: CartItem[];
  favorites: string[];
  orders: Order[];
  coupons: Coupon[];
  user: User;
  notifications: Notification[];
  chatMessages: ChatMessage[];
  chatTyping: boolean;
  /** true após enviar mensagem que aguarda resposta da loja (sem automática). */
  chatAwaitingStore: boolean;
  schoolList: SchoolListItem[];
  giftList: GiftListItem[];
  /** Faixa de frete do cabeçalho (admin liga/edita; desligada por padrão). */
  shippingBanner: ShippingBannerSettings;
  /** Aviso de funcionamento/feriado ativo (null = nenhum). */
  holidayNotice: HolidayNotice | null;
  storeStatus: StoreStatus;
  /** Opções de entrega ligadas, com a taxa do servidor. */
  deliveryOptions: DeliveryOption[];
  refreshStoreSettings: () => Promise<void>;
  activeTheme: 'light' | 'dark';
  /** true somente se o papel na equipe for administrador. */
  isAdmin: boolean;
  /** Papel na equipe (admin/gerente/atendente) ou null p/ cliente comum. */
  staffRole: StaffRole | null;
  /** true somente com sessão válida do Supabase Auth. */
  isLogged: boolean;
  /** false = sem VITE_SUPABASE_URL/ANON_KEY: modo vitrine, login desabilitado. */
  authConfigured: boolean;
  /** false enquanto a sessão inicial ainda está sendo verificada. */
  authReady: boolean;
  
  // Cart Actions
  addToCart: (product: Product, quantity: number) => void;
  removeFromCart: (productId: string) => void;
  updateCartQuantity: (productId: string, quantity: number) => void;
  clearCart: () => void;
  
  // Favorites
  toggleFavorite: (productId: string) => void;
  
  // Order Actions
  placeOrder: (paymentMethod: string, deliveryOption: string, addressId: string, appliedCoupon: string | null, cpfNaNota?: { cpfOnInvoice: boolean; cpf?: string }, note?: string) => Promise<Order>;
  refreshOrders: () => Promise<Order[]>;
  /** Busca o detalhe completo (comprovante/CPF) e mescla na lista. */
  loadOrderDetail: (orderId: string) => Promise<Order>;
  /** Cadastra pedido manual do PDV (admin): servidor recalcula e baixa estoque. */
  addManualOrder: (payload: ManualOrderPayload) => Promise<Order>;
  validateCoupon: (code: string) => Promise<{ coupon: Coupon; subtotal: number; discount: number }> ;
  updateOrderStatus: (orderId: string, status: 'Pendente' | 'Preparando' | 'Enviado' | 'Entregue') => Promise<void>;
  /** Cancela pedido (gerente/admin; servidor valida e estorna). */
  cancelOrder: (orderId: string, reason: string) => Promise<void>;
  /** Atribui/remove o motoboy de um pedido de delivery (equipe). */
  assignOrderCourier: (orderId: string, courierId: string | null) => Promise<void>;
  uploadPixReceipt: (orderId: string, base64Receipt: string) => Promise<void>;
  confirmPixPayment: (orderId: string) => Promise<void>;
  
  // Product Reviews
  addReview: (productId: string, rating: number, comment: string) => Promise<void>;
  
  // Notifications
  addNotification: (title: string, description: string) => void;
  markNotificationsAsRead: () => void;
  
  // Chat support / atendimento com a loja
  sendChatMessage: (text: string, sender: 'user' | 'support') => void;
  /** Recarrega o histórico da conversa (respostas da loja entram aqui). */
  refreshChatHistory: () => Promise<void>;
  
  // Settings / Admin control
  toggleTheme: () => void;
  
  // Admin product/category/coupon actions
  addProduct: (product: Omit<Product, 'id' | 'reviews' | 'relatedProducts' | 'rating'>) => Promise<Product>;
  updateProduct: (product: Product) => Promise<Product>;
  deleteProduct: (productId: string) => Promise<void>;
  addCoupon: (coupon: Coupon) => Promise<void>;
  toggleCouponStatus: (code: string) => Promise<void>;
  deleteCoupon: (code: string) => Promise<void>;
  
  // Extras
  toggleSchoolListItem: (id: string) => void;
  addSchoolListItem: (name: string, quantity: number) => void;
  addAllSchoolListToCart: () => void;
  toggleGiftListReservation: (id: string) => void;
  addGiftItem: (name: string, description: string) => void;
  updateUserProfile: (name: string, email: string, phone: string, addressText: string) => void;

  // Endereços de entrega (persistidos em customers.addresses via perfil).
  // Lançam erro se não salvar no servidor — nada de sucesso fingido.
  addAddress: (data: Omit<DeliveryAddress, 'id'>) => Promise<DeliveryAddress>;
  updateAddress: (id: string, data: Omit<DeliveryAddress, 'id'>) => Promise<DeliveryAddress>;
  deleteAddress: (id: string) => Promise<void>;
  setDefaultAddress: (id: string) => Promise<void>;
  
  // WhatsApp Settings
  whatsappNumber: string;
  whatsappMessage: string;
  updateWhatsappSettings: (number: string, message: string) => void;

  // Auth real (Supabase Auth). Admin não tem login próprio: é o mesmo
  // login, e o papel vem da tabela `admins`.
  loginCustomer: (email: string, password: string) => Promise<{ isAdmin: boolean; staffRole: StaffRole | null }>;
  registerCustomer: (name: string, email: string, password: string, phone: string) => Promise<{ needsEmailConfirmation: boolean }>;
  logoutCustomer: () => Promise<void>;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

// Cache local SOMENTE para dados não sensíveis (carrinho, favoritos, tema,
// listas). Pedidos, perfil, cupons e chat NÃO são persistidos no navegador:
// a fonte de verdade é o servidor/Supabase. Valores legados "ENC:" da antiga
// falsa criptografia (chave hardcoded removida) são descartados.
function safeParseLocalStorage<T>(key: string, defaultValue: T): T {
  try {
    const value = localStorage.getItem(key);
    if (!value) return defaultValue;
    if (value.startsWith("ENC:")) {
      localStorage.removeItem(key);
      return defaultValue;
    }
    const trimmed = value.trim();
    if (trimmed.startsWith("<") || trimmed.includes("<!DOCTYPE")) {
      localStorage.removeItem(key);
      return defaultValue;
    }
    return JSON.parse(value) as T;
  } catch (e) {
    console.warn(`[LocalStorage] Erro ao ler a chave "${key}", redefinindo:`, e);
    localStorage.removeItem(key);
    return defaultValue;
  }
}

function plainLocalStorageValue(key: string, fallback: string): string {
  const raw = localStorage.getItem(key);
  if (!raw || raw.startsWith("ENC:")) {
    if (raw) localStorage.removeItem(key);
    return fallback;
  }
  return raw;
}

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Load initial states from localStorage if available, otherwise use initial data
  // Produtos vêm só do banco (API/Supabase). Começa vazio: sem seed fictício.
  const [products, setProducts] = useState<Product[]>([]);
  
  const [cart, setCart] = useState<CartItem[]>(() => {
    // Remove itens dos antigos produtos de exemplo (ids curtos do seed),
    // que não existem no banco e quebrariam o checkout/pedido.
    const saved = safeParseLocalStorage<CartItem[]>('capi_cart', []);
    return Array.isArray(saved)
      ? saved.filter(item => item?.product?.id && !/^prod-\d{1,3}$/.test(item.product.id))
      : [];
  });
  
  // Geração do carrinho (compartilhada entre abas via localStorage, mas
  // lida uma vez por aba): aba antiga finalizando depois da compra feita
  // em outra aba usa a geração antiga e cai na mesma chave de idempotência.
  const cartGenerationRef = useRef<number>(readCartGeneration());

  const [favorites, setFavorites] = useState<string[]>(() => {
    const saved = safeParseLocalStorage<string[]>('capi_favorites', []);
    return Array.isArray(saved) ? saved.filter(id => !/^prod-\d{1,3}$/.test(id)) : [];
  });
  
  const [orders, setOrders] = useState<Order[]>([]);
  
  // Cupons: só admin lista (via API); cliente valida código no servidor.
  const [coupons, setCoupons] = useState<Coupon[]>([]);

  // Faixa de frete: escondida até a administração ligar nas Configurações
  // da loja. Sem API/tabela/configuração, continua escondida.
  const [shippingBanner, setShippingBanner] =
    useState<ShippingBannerSettings>(DEFAULT_SHIPPING_BANNER);
  const [holidayNotice, setHolidayNotice] = useState<HolidayNotice | null>(null);
  const [storeStatus, setStoreStatus] = useState<StoreStatus>(DEFAULT_STORE_STATUS);
  const [deliveryOptions, setDeliveryOptions] =
    useState<DeliveryOption[]>(DEFAULT_DELIVERY_OPTIONS.filter(o => o.enabled));
  const refreshStoreSettings = async () => {
    try {
      const data = await clientGetStoreSettings();
      setShippingBanner(data.shippingBanner);
      setHolidayNotice(data.holidayNotice);
      setStoreStatus(data.storeStatus);
      if (data.deliveryOptions.length > 0) setDeliveryOptions(data.deliveryOptions);
      // WhatsApp configurado no admin; removido lá = some da loja.
      setWhatsappNumber(data.whatsappNumber ?? '');
    } catch {
      setShippingBanner(DEFAULT_SHIPPING_BANNER);
      setHolidayNotice(null);
      // Sem API, mantém o número padrão já exibido.
    }
  };
  
  // Perfil vem da sessão do Supabase Auth; deslogado = visitante.
  const [user, setUser] = useState<User>(INITIAL_USER);
  
  // Notificações do cliente: SOMENTE promoções reais (produto com
  // promoPrice válido e estoque). Nada de boas-vindas, carrinho, login etc.
  // Promoções já vistas ficam marcadas neste aparelho para o badge não
  // voltar a cada visita; promoção nova (ou preço novo) volta a avisar.
  const [readPromoIds, setReadPromoIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('capi_promo_notifications_read');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x: unknown) => typeof x === 'string') : [];
    } catch { return []; }
  });
  const notifications: Notification[] = useMemo(() => products
    .filter(p => p.promoPrice !== undefined && p.promoPrice > 0 && p.promoPrice < p.price && p.stock > 0)
    .map(p => {
      const id = `promo-${p.id}-${p.promoPrice}`;
      const pct = Math.round(((p.price - (p.promoPrice as number)) / p.price) * 100);
      return {
        id,
        title: `Promoção: ${p.name}`,
        description: `De R$ ${p.price.toFixed(2).replace('.', ',')} por R$ ${(p.promoPrice as number).toFixed(2).replace('.', ',')}${pct > 0 ? ` (${pct}% off)` : ''}.`,
        timestamp: 'Em promoção agora',
        read: readPromoIds.includes(id),
      };
    }), [products, readPromoIds]);
  
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([
    { id: "chat-1", sender: "support", text: "Olá! Seja bem-vindo ao Atendimento da Capitão Embalagens. Pergunte sobre produtos, entrega, pagamento, cupom ou cashback.", timestamp: "" }
  ]);
  const [chatTyping, setChatTyping] = useState(false);
  const [chatAwaitingStore, setChatAwaitingStore] = useState(false);
  
  const [schoolList, setSchoolList] = useState<SchoolListItem[]>(() => {
    return safeParseLocalStorage('capi_school_list_v2', INITIAL_SCHOOL_LIST);
  });
  
  const [giftList, setGiftList] = useState<GiftListItem[]>(() => {
    return safeParseLocalStorage('capi_gift_list_v2', INITIAL_GIFT_LIST);
  });
  
  const [activeTheme, setActiveTheme] = useState<'light' | 'dark'>(() => {
    const local = localStorage.getItem('capi_theme');
    return (local as 'light' | 'dark') || 'light';
  });
  
  // Sessão do Supabase Auth é a única fonte de verdade de login/admin.
  // (Flags antigas capi_is_admin/capi_is_logged são removidas no mount.)
  const [staffRole, setStaffRole] = useState<StaffRole | null>(null);
  const isAdmin = staffRole === 'admin';
  const [isLogged, setIsLogged] = useState<boolean>(false);
  const [authReady, setAuthReady] = useState<boolean>(!isSupabaseConfigured);

  // WhatsApp da loja: começa no número oficial padrão e é substituído
  // pelo configurado no admin (Configurações da loja) ao carregar as
  // configurações; removido no admin = '' e o botão/link some.
  // Valor antigo salvo no aparelho não é mais usado.
  const [whatsappNumber, setWhatsappNumber] = useState<string>(STORE_WHATSAPP_NUMBER);

  const [whatsappMessage, setWhatsappMessage] = useState<string>(STORE_WHATSAPP_MESSAGE);

  // Persistência local em texto puro, só do não sensível. (localStorage não
  // é cofre: nada de pedidos/perfil/cupons/chat aqui.)
  useEffect(() => { localStorage.setItem('capi_cart', JSON.stringify(cart)); }, [cart]);
  useEffect(() => { localStorage.setItem('capi_favorites', JSON.stringify(favorites)); }, [favorites]);
  useEffect(() => { localStorage.setItem('capi_school_list_v2', JSON.stringify(schoolList)); }, [schoolList]);
  useEffect(() => { localStorage.setItem('capi_gift_list_v2', JSON.stringify(giftList)); }, [giftList]);
  useEffect(() => { localStorage.setItem('capi_theme', activeTheme); }, [activeTheme]);
  useEffect(() => {
    if (activeTheme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [activeTheme]);
  // Configurações exibidas ao cliente (faixa de frete e WhatsApp).
  useEffect(() => { void refreshStoreSettings(); }, []);

  // Catálogo: só o banco. Vazio = nenhum produto real cadastrado ainda.
  useEffect(() => {
    clientGetProducts()
      .then(data => setProducts(Array.isArray(data) ? data : []))
      .catch(err => {
        console.log("Produtos não carregados do servidor:", err);
        setProducts([]);
      });
  }, []);

  // Sessão Supabase Auth: estado inicial + onAuthStateChange.
  useEffect(() => {
    // Limpa flags legadas que fingiam login/admin.
    localStorage.removeItem('capi_is_admin');
    localStorage.removeItem('capi_is_logged');
    localStorage.removeItem('capi_user');
    // Cache legado sensível / falsa criptografia: não persiste mais.
    for (const key of ['capi_products', 'capi_orders', 'capi_coupons', 'capi_notifications', 'capi_chat']) {
      localStorage.removeItem(key);
    }

    if (!isSupabaseConfigured) {
      setAuthReady(true);
      return;
    }

    let cancelled = false;

    const applySession = async (session: { user: any } | null) => {
      if (cancelled) return;
      if (!session?.user) {
        setIsLogged(false);
        setStaffRole(null);
        setCoupons([]);
        setOrders([]);
        setUser(INITIAL_USER);
        setAuthReady(true);
        return;
      }
      const [profile, role] = await Promise.all([
        fetchUserProfile(session.user),
        checkStaffRole(session.user.id),
      ]);
      if (cancelled) return;
      setUser(profile);
      setStaffRole(role);
      setIsLogged(true);
      setAuthReady(true);
      // Pedidos só fazem sentido logado (API recebe o Bearer da sessão).
      clientGetOrders()
        .then(data => { if (!cancelled && Array.isArray(data)) setOrders(data); })
        .catch(err => console.log("Pedidos não carregados do servidor:", err));
      if (role === 'admin' || role === 'gerente') {
        clientGetCoupons()
          .then(data => { if (!cancelled) setCoupons(data); })
          .catch(err => console.log("Cupons não carregados do servidor:", err));
      } else {
        setCoupons([]);
      }
    };

    authGetSession().then(applySession).catch(() => setAuthReady(true));
    const unsubscribe = authOnSessionChange(session => { void applySession(session); });
    return () => { cancelled = true; unsubscribe(); };
  }, []);

  // Cart Functions
  const addToCart = (product: Product, quantity: number) => {
    setCart(prev => {
      const exists = prev.find(item => item.product.id === product.id);
      if (exists) {
        return prev.map(item =>
          item.product.id === product.id
            ? { ...item, quantity: Math.min(item.quantity + quantity, product.stock) }
            : item
        );
      }
      return [...prev, { product, quantity: Math.min(quantity, product.stock) }];
    });
    
    // Auto trigger notification
    addNotification(
      "Produto Adicionado!",
      `Você adicionou ${quantity}x "${product.name}" ao seu carrinho.`
    );
  };

  const removeFromCart = (productId: string) => {
    setCart(prev => prev.filter(item => item.product.id !== productId));
  };

  const updateCartQuantity = (productId: string, quantity: number) => {
    if (quantity <= 0) {
      removeFromCart(productId);
      return;
    }
    setCart(prev =>
      prev.map(item =>
        item.product.id === productId ? { ...item, quantity } : item
      )
    );
  };

  const clearCart = () => {
    setCart([]);
    // Carrinho limpo = próxima compra é outra: avança a geração para a
    // chave de idempotência do próximo checkout ser nova.
    const next = Math.max(cartGenerationRef.current, readCartGeneration()) + 1;
    cartGenerationRef.current = next;
    try {
      localStorage.setItem('capi_cart_gen', String(next));
    } catch {
      // sem localStorage, a geração desta aba já avançou
    }
  };

  // Favorites
  const toggleFavorite = (productId: string) => {
    const product = products.find(p => p.id === productId);
    setFavorites(prev => {
      const isFav = prev.includes(productId);
      if (isFav) {
        return prev.filter(id => id !== productId);
      } else {
        if (product) {
          addNotification(
            "Favoritado!",
            `"${product.name}" foi adicionado aos seus favoritos.`
          );
        }
        return [...prev, productId];
      }
    });
  };

  // Place Order — o servidor é a fonte de verdade: total, estoque, cupom e
  // cashback são calculados/debitados na RPC transacional. Se a API recusar
  // (sem login, PIX indisponível, estoque, cupom...), o erro sobe para a tela
  // e o carrinho permanece intacto — nada de pedido "local" fingindo sucesso.
  const placeOrder = async (
    paymentMethod: string,
    deliveryOption: string,
    addressId: string,
    appliedCoupon: string | null,
    cpfNaNota?: { cpfOnInvoice: boolean; cpf?: string },
    note?: string
  ): Promise<Order> => {
    const chosenDelivery = deliveryOptions.find(
      o => o.id === deliveryOption || o.label === deliveryOption
    );
    const isPickup = chosenDelivery
      ? !chosenDelivery.requiresAddress
      : deliveryOption === "Retirada na Loja" || deliveryOption === "Retirada" || deliveryOption === "Balcão";
    const selectedAddress =
      user.addresses.find(addr => addr.id === addressId) ||
      user.addresses.find(addr => addr.isDefault) ||
      user.addresses[0];
    if (!selectedAddress && !isPickup) {
      throw new Error("Cadastre um endereço de entrega antes de finalizar o pedido.");
    }
    if (cart.length === 0) throw new Error("Seu carrinho está vazio.");

    const serverOrder = await clientAddOrder({
      items: cart.map(item => ({
        productId: item.product.id,
        quantity: item.quantity,
      })),
      paymentMethod,
      deliveryOption,
      address: selectedAddress && !isPickup
        ? {
            street: selectedAddress.street,
            number: selectedAddress.number,
            complement: selectedAddress.complement,
            neighborhood: selectedAddress.neighborhood,
            nickname: selectedAddress.nickname,
            city: selectedAddress.city,
            state: selectedAddress.state,
            zipCode: selectedAddress.zipCode,
          }
        : {
            // Retirada na loja não exige endereço cadastrado.
            street: chosenDelivery?.label || "Retirada na Loja",
            number: "",
            city: "",
            state: "",
            zipCode: "",
          },
      couponCode: appliedCoupon,
      useCashback: true,
      // Mesma chave para o mesmo carrinho/checkout em qualquer aba:
      // finalizar nas duas não duplica o pedido.
      idempotencyKey: checkoutIdempotencyKey(
        cartGenerationRef.current,
        [
          cart
            .map(item => `${item.product.id}x${item.quantity}`)
            .sort()
            .join(','),
          paymentMethod,
          deliveryOption,
          isPickup ? '' : selectedAddress?.id || '',
          (note || '').trim(),
          appliedCoupon || '',
          cpfNaNota?.cpfOnInvoice ? cpfNaNota.cpf || '' : '',
        ].join('|')
      ),
      cpfOnInvoice: cpfNaNota?.cpfOnInvoice === true,
      cpf: cpfNaNota?.cpfOnInvoice ? cpfNaNota.cpf : undefined,
      note: (note || '').trim() || undefined,
    });

    setOrders(prev => [serverOrder, ...prev.filter(o => o.id !== serverOrder.id)]);
    if (
      serverOrder.cashbackBalance !== undefined ||
      serverOrder.loyaltyPointsBalance !== undefined
    ) {
      setUser(prev => ({
        ...prev,
        cashback: serverOrder.cashbackBalance ?? prev.cashback,
        loyaltyPoints: serverOrder.loyaltyPointsBalance ?? prev.loyaltyPoints,
      }));
    }
    // Estoque baixou no servidor: recarrega o catálogo (best-effort).
    clientGetProducts()
      .then(data => { if (data && data.length > 0) setProducts(data); })
      .catch(() => {});
    addNotification(
      "Pedido registrado no servidor!",
      paymentMethod === 'PIX' && !serverOrder.pixConfirmed
        ? `Pedido ${serverOrder.id} criado. Pague o PIX para confirmarmos o pagamento.`
        : `Pedido ${serverOrder.id} confirmado no backend da Capitão Embalagens.`
    );
    clearCart();
    return serverOrder;
  };

  const addManualOrder = async (payload: ManualOrderPayload): Promise<Order> => {
    const serverOrder = await clientCreateManualOrder({
      ...payload,
      idempotencyKey: payload.idempotencyKey || newIdempotencyKey(),
    });
    setOrders(prev => [serverOrder, ...prev.filter(o => o.id !== serverOrder.id)]);
    // Estoque baixou no servidor: reflete na hora e recarrega o catálogo.
    setProducts(prev => prev.map(p => {
      const item = payload.items.find(i => i.productId === p.id);
      return item ? { ...p, stock: Math.max(0, p.stock - item.quantity) } : p;
    }));
    clientGetProducts()
      .then(data => { if (data && data.length > 0) setProducts(data); })
      .catch(() => {});
    addNotification(
      "Pedido cadastrado!",
      `Pedido ${serverOrder.id} entrou na aba Preparando do PDV.`
    );
    return serverOrder;
  };

  const refreshOrders = async (): Promise<Order[]> => {
    const data = await clientGetOrders();
    if (Array.isArray(data)) {
      // Lista é leve (sem comprovante/CPF): preserva o detalhe já
      // carregado para impressão/cartão não perderem CPF/comprovante.
      setOrders(prev => {
        const prevById = new Map<string, Order>(prev.map(o => [o.id, o]));
        return data.map(o => {
          const old = prevById.get(o.id);
          if (!old) return o;
          return {
            ...o,
            pixReceipt: o.pixReceipt ?? old.pixReceipt,
            hasPixReceipt: o.hasPixReceipt ?? old.hasPixReceipt,
            address: {
              ...o.address,
              cpf: o.address?.cpf ?? old.address?.cpf,
            },
          };
        });
      });
    }
    return data;
  };

  const loadOrderDetail = async (orderId: string): Promise<Order> => {
    const detail = await clientGetOrder(orderId);
    setOrders(prev => prev.map(o => (o.id === orderId ? detail : o)));
    return detail;
  };

  const validateCoupon = async (code: string) => {
    return clientValidateCoupon(
      code,
      cart.map(item => ({ productId: item.product.id, quantity: item.quantity }))
    );
  };

  const updateOrderStatus = async (orderId: string, status: 'Pendente' | 'Preparando' | 'Enviado' | 'Entregue'): Promise<void> => {
    let desc = "";
    if (status === 'Preparando') desc = "Os itens estão sendo selecionados e embalados com todo cuidado pela nossa equipe.";
    if (status === 'Enviado') desc = `O pedido foi despachado via entrega selecionada.`;
    if (status === 'Entregue') desc = "O pedido foi entregue no endereço solicitado. Obrigado por comprar na Capitão Embalagens!";

    const updatedHistory = [
      ...(orders.find(o => o.id === orderId)?.statusHistory || []),
      {
        status,
        date: new Date().toISOString().replace('T', ' ').substring(0, 16),
        description: desc
      }
    ];

    // Só muda na tela depois que o servidor confirma. Se recusar, o
    // erro sobe para quem chamou mostrar — nada de status fingido.
    const updatedOrder = await clientUpdateOrderStatus(orderId, status, updatedHistory);
    setOrders(prev => prev.map(ord => {
      if (ord.id !== orderId) return ord;
      return {
        ...updatedOrder,
        pixReceipt: updatedOrder.pixReceipt ?? ord.pixReceipt,
        address: { ...updatedOrder.address, cpf: updatedOrder.address?.cpf ?? ord.address?.cpf },
      };
    }));
  };

  const cancelOrder = async (orderId: string, reason: string): Promise<void> => {
    // Só muda na tela depois que o servidor confirma o cancelamento e
    // o estorno. Atendente recebe o erro do servidor (sem acesso).
    const cancelled = await clientCancelOrder(orderId, reason.trim());
    setOrders(prev => prev.map(ord => {
      if (ord.id !== orderId) return ord;
      return {
        ...cancelled,
        pixReceipt: cancelled.pixReceipt ?? ord.pixReceipt,
        address: { ...cancelled.address, cpf: cancelled.address?.cpf ?? ord.address?.cpf },
      };
    }));
    // Estoque voltou no servidor: recarrega o catálogo (best-effort).
    clientGetProducts()
      .then(data => { if (data && data.length > 0) setProducts(data); })
      .catch(() => {});
  };

  const assignOrderCourier = async (orderId: string, courierId: string | null): Promise<void> => {
    // Só muda na tela depois que o servidor confirma a atribuição.
    const updated = await clientAssignOrderCourier(orderId, courierId);
    setOrders(prev => prev.map(ord => {
      if (ord.id !== orderId) return ord;
      return {
        ...updated,
        pixReceipt: updated.pixReceipt ?? ord.pixReceipt,
        address: { ...updated.address, cpf: updated.address?.cpf ?? ord.address?.cpf },
      };
    }));
  };

  // Product Reviews: gravada no servidor; só aparece após confirmar.
  const addReview = async (productId: string, rating: number, comment: string): Promise<void> => {
    const updated = await clientAddReview(productId, rating, comment.trim().slice(0, 500));
    setProducts(prev => prev.map(prod => (prod.id === productId ? updated : prod)));
  };

  // Notifications: só promoção real entra no sino (ver derivação acima).
  // Ações do dia a dia (carrinho, login, perfil...) NÃO geram notificação;
  // addNotification é mantido como no-op para compatibilidade das chamadas.
  const addNotification = (_title: string, _description: string) => {};
  const markNotificationsAsRead = () => {
    setReadPromoIds(prev => {
      const next = Array.from(new Set([...prev, ...notifications.map(n => n.id)]));
      try { localStorage.setItem('capi_promo_notifications_read', JSON.stringify(next)); } catch {}
      return next;
    });
  };

  // Atendimento: a conversa tem um id (uuid) guardado NESTE aparelho — é o
  // segredo que liga o cliente ao histórico e às respostas da loja (admin).
  // Só o id fica no navegador; as mensagens vivem no servidor.
  const getChatConversationId = (): string => {
    const KEY = 'capi_chat_conversation_id';
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    try {
      const saved = localStorage.getItem(KEY);
      if (saved && uuidRe.test(saved)) return saved;
    } catch {}
    const fresh = (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
      ? crypto.randomUUID()
      : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
          const r = (Math.random() * 16) | 0;
          return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
        });
    try { localStorage.setItem(KEY, fresh); } catch {}
    return fresh;
  };

  const mapChatApiMessage = (m: ChatApiMessage): ChatMessage => ({
    id: m.id,
    sender: m.sender === 'cliente' ? 'user' : 'support',
    source: m.sender,
    authorLabel: m.authorLabel,
    text: m.text,
    timestamp: m.createdAt
      ? new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : '',
  });

  // Histórico + respostas novas da loja. Mescla por id, sem duplicar e sem
  // apagar mensagens locais ainda não confirmadas pelo servidor.
  const refreshChatHistory = async (): Promise<void> => {
    try {
      const { messages } = await clientGetChatHistory(getChatConversationId());
      if (!messages.length) return;
      // Estado honesto de espera: aguardando a loja se a última palavra é
      // do cliente ou da mensagem programada de espera; resposta da loja
      // (admin) encerra a espera.
      const last = messages[messages.length - 1];
      if (last.sender === 'admin') setChatAwaitingStore(false);
      else if (last.sender === 'cliente') setChatAwaitingStore(true);
      else if (last.text.startsWith('Obrigado pela paciência!')) setChatAwaitingStore(true);
      const serverMessages = messages.map(mapChatApiMessage);
      setChatMessages(prev => {
        const serverIds = new Set(serverMessages.map(m => m.id));
        const localOnly = prev.filter(m =>
          m.id !== 'chat-1' && !serverIds.has(m.id) &&
          !serverMessages.some(sm => sm.sender === m.sender && sm.text === m.text)
        );
        return [...serverMessages, ...localOnly];
      });
    } catch {
      // Sem histórico (tabela ainda não criada/rede): chat segue como antes.
    }
  };

  // Chat support: nunca quebra a tela. Timeout + 1 retry em falha de rede/5xx;
  // 429 vira aviso amigável. Regra do dono: resposta automática SÓ na
  // primeira mensagem do cliente; da segunda em diante a mensagem fica
  // aguardando a loja (admin responde no painel; se demorar >10 min, o
  // servidor manda a mensagem programada de espera). Fallback local segue
  // a mesma regra: só na primeira.
  const sendChatMessage = (text: string, sender: 'user' | 'support') => {
    const clean = text.trim().slice(0, 1000);
    if (!clean) return;
    const isFirstCustomerMessage =
      sender === 'user' && !chatMessages.some(m => m.sender === 'user');
    const stamp = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const uid = () => `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const tempId = uid();
    const messageKey = newIdempotencyKey();
    setChatMessages(prev => [...prev, { id: tempId, sender, source: sender === 'user' ? 'cliente' : 'sistema', authorLabel: sender === 'user' ? 'Você' : 'Capitão Capião', text: clean, timestamp: stamp() }]);
    if (sender !== 'user') return;

    const localFallback = (userTxt: string) => {
      const txt = userTxt.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (/(frete|entrega|envio|retirada|prazo)/.test(txt)) return "No checkout: retirada sem custo de frete, entrega local por R$ 10,00 ou transportadora por R$ 19,90. O prazo é confirmado pela loja após o pedido, e você acompanha o status em Minha Conta.";
      if (/(pagamento|pix|cartao|boleto|pagar)/.test(txt)) return "No checkout você pode pagar via PIX pelo Mercado Pago (quando disponível, o QR Code aparece após finalizar) ou pagar na entrega/retirada.";
      if (/(cupom|desconto|promocao)/.test(txt)) return "Se você tiver um código de cupom, digite no campo de cupom do carrinho: o sistema valida na hora e mostra o desconto. Promoções de produto aparecem no sino da loja.";
      if (/(cashback|fidelidade|pontos)/.test(txt)) return "Cada compra devolve 5% em cashback na sua conta, aplicado automaticamente no próximo carrinho. O saldo aparece no seu perfil.";
      if (/(pedido|status|rastreio)/.test(txt)) return "Você acompanha o status do seu pedido em Minha Conta, no histórico de pedidos.";
      return "Posso ajudar com produtos do catálogo, entrega, pagamento, cupom e cashback. Confira produtos, preços e estoque na busca da loja — se um item não aparecer, ele ainda não está cadastrado para venda.";
    };

    const askServer = async (attempt: number): Promise<{ text: string | null; autoReply: boolean; rateLimited?: boolean; messages: ChatApiMessage[] }> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        // Bearer só se logado: servidor vincula nome/e-mail à conversa.
        const session = await authGetSession().catch(() => null);
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
          },
          body: JSON.stringify({ message: clean, conversationId: getChatConversationId(), idempotencyKey: messageKey }),
          signal: controller.signal,
        });
        if (res.status === 429) return { text: "Você mandou muitas mensagens seguidas. Aguarde um minutinho e tente de novo, por favor.", autoReply: false, rateLimited: true, messages: [] };
        if (!res.ok) throw new Error(`chat ${res.status}`);
        const data = await res.json().catch(() => null);
        // Sem automática (2ª mensagem em diante): text vem null de propósito.
        if (data && data.autoReply === false) {
          return { text: null, autoReply: false, messages: Array.isArray(data.messages) ? data.messages : [] };
        }
        if (!data || typeof data.text !== 'string' || !data.text.trim()) throw new Error('resposta vazia');
        return { text: data.text, autoReply: true, messages: Array.isArray(data.messages) ? data.messages : [] };
      } catch (err) {
        if (attempt < 1) return askServer(attempt + 1);
        throw err;
      } finally {
        clearTimeout(timer);
      }
    };

    // "Digitando…" só quando pode vir automática (primeira mensagem);
    // nas demais, nada de fingir digitação — mostra aguardando a loja.
    if (isFirstCustomerMessage) setChatTyping(true);
    askServer(0)
      .catch((): { text: string | null; autoReply: boolean; rateLimited?: boolean; messages: ChatApiMessage[] } => isFirstCustomerMessage
        ? { text: localFallback(clean), autoReply: true, messages: [] as ChatApiMessage[] }
        : { text: null, autoReply: false, messages: [] as ChatApiMessage[] })
      .then(({ text: reply, autoReply, rateLimited, messages }) => {
        if (messages.length) {
          // Servidor gravou: troca a mensagem temporária pelas reais.
          const serverMessages = messages.map(mapChatApiMessage);
          setChatMessages(prev => {
            const rest = prev.filter(m => m.id !== tempId && m.id !== 'chat-1');
            const known = new Set(rest.map(m => m.id));
            return [...rest, ...serverMessages.filter(m => !known.has(m.id))];
          });
        } else if (reply) {
          setChatMessages(prev => [...prev, { id: uid(), sender: 'support', source: 'sistema', authorLabel: 'Capitão Capião', text: reply, timestamp: stamp() }]);
        }
        // Aguardando a loja: sem automática e sem erro de limite.
        setChatAwaitingStore(!autoReply && !rateLimited);
      })
      .finally(() => setChatTyping(false));
  };

  // Settings / Themes
  const toggleTheme = () => {
    setActiveTheme(prev => prev === 'light' ? 'dark' : 'light');
  };

  const uploadPixReceipt = async (orderId: string, base64Receipt: string): Promise<void> => {
    try {
      // Mesma regra do servidor: só PNG/JPG/WebP (sem SVG), até ~1,1 MB.
      if (!/^data:image\/(png|jpeg|webp);base64,/.test(base64Receipt) || base64Receipt.length > 1_500_000) {
        throw new Error("Comprovante inválido: envie imagem PNG, JPG ou WebP.");
      }
      const order = orders.find(o => o.id === orderId);
      if (!order) throw new Error("Pedido não encontrado.");

      const dateStr = new Date().toISOString().replace("T", " ").substring(0, 16);
      const updatedHistory = [
        ...order.statusHistory,
        {
          status: order.status,
          date: dateStr,
          description: "Comprovante de pagamento PIX recebido. Aguardando conferência administrativa."
        }
      ];

      const saved = await clientUploadPixReceipt(orderId, base64Receipt, updatedHistory);
      setOrders(prev => prev.map(ord => ord.id === orderId ? { ...saved, pixReceipt: saved.pixReceipt ?? base64Receipt, hasPixReceipt: true } : ord));
      addNotification("Comprovante Enviado!", "Seu comprovante PIX foi enviado com sucesso e está em análise!");
    } catch (err: any) {
      console.error("Erro ao fazer upload do comprovante PIX:", err);
      addNotification("Comprovante não enviado", err.message || "O comprovante não foi enviado ao servidor. Tente novamente.");
      throw err;
    }
  };

  const confirmPixPayment = async (orderId: string): Promise<void> => {
    try {
      const order = orders.find(o => o.id === orderId);
      if (!order) throw new Error("Pedido não encontrado.");

      const dateStr = new Date().toISOString().replace("T", " ").substring(0, 16);
      const updatedHistory = [
        ...order.statusHistory,
        {
          status: "Preparando",
          date: dateStr,
          description: "Pagamento PIX confirmado eletronicamente! Iniciando separação dos itens."
        }
      ];

      const saved = await clientConfirmPixPayment(orderId, updatedHistory);
      setOrders(prev => prev.map(ord => ord.id === orderId ? { ...saved, pixReceipt: saved.pixReceipt ?? ord.pixReceipt, address: { ...saved.address, cpf: saved.address?.cpf ?? ord.address?.cpf } } : ord));
      addNotification("Pagamento Confirmado!", `O pedido ${orderId} foi confirmado e enviado para separação!`);
    } catch (err: any) {
      console.error("Erro ao confirmar pagamento PIX:", err);
      addNotification("PIX não confirmado", err.message || "O PIX não foi confirmado no servidor. Tente novamente.");
      throw err;
    }
  };

  // Admin Actions
  // Produto só entra na lista depois de salvo no banco (mesma fonte do
  // pedido manual/PDV). Se o servidor recusar, o erro sobe para a tela —
  // nada de produto "local" que depois não existe para vender.
  const addProduct = async (
    newProd: Omit<Product, 'id' | 'reviews' | 'relatedProducts' | 'rating'>
  ): Promise<Product> => {
    const backendProduct = await clientAddProduct(newProd);
    setProducts(prev => [backendProduct, ...prev.filter(p => p.id !== backendProduct.id)]);
    addNotification("Novo Produto Cadastrado!", `O produto "${backendProduct.name}" foi salvo no banco e já pode ser vendido.`);
    return backendProduct;
  };

  const updateProduct = async (updated: Product): Promise<Product> => {
    const backendProduct = await clientUpdateProduct(updated);
    setProducts(prev => prev.map(p => p.id === updated.id ? backendProduct : p));
    addNotification("Produto Sincronizado!", `O produto "${backendProduct.name}" foi salvo no servidor.`);
    return backendProduct;
  };

  const deleteProduct = async (productId: string): Promise<void> => {
    const p = products.find(prod => prod.id === productId);
    await clientDeleteProduct(productId);
    setProducts(prev => prev.filter(item => item.id !== productId));
    if (p) {
      addNotification("Produto Removido!", `O produto "${p.name}" foi removido do banco.`);
    }
  };

  // Cupons são gerenciados no servidor (tabela `coupons`, só admin).
  const addCoupon = async (coupon: Coupon): Promise<void> => {
    const created = await clientCreateCoupon(coupon);
    setCoupons(prev => [created, ...prev.filter(c => c.code !== created.code)]);
    addNotification("Cupom de Desconto Criado!", `O cupom "${created.code}" está ativo para compras.`);
  };

  const toggleCouponStatus = async (code: string): Promise<void> => {
    const current = coupons.find(c => c.code === code);
    const updated = await clientUpdateCoupon(code, {
      isActive: !(current?.isActive ?? true),
    });
    setCoupons(prev => prev.map(c => (c.code === code ? updated : c)));
  };

  const deleteCoupon = async (code: string): Promise<void> => {
    await clientDeleteCoupon(code);
    setCoupons(prev => prev.filter(c => c.code !== code));
    addNotification("Cupom Removido", `O cupom "${code}" foi removido do servidor.`);
  };

  // Extras list managers
  const toggleSchoolListItem = (id: string) => {
    setSchoolList(prev =>
      prev.map(item => item.id === id ? { ...item, addedToCart: !item.addedToCart } : item)
    );
  };

  const addSchoolListItem = (name: string, quantity: number) => {
    const cleanName = name.trim().slice(0, 80);
    if (!cleanName) return;
    setSchoolList(prev => [...prev, {
      id: `school-${Date.now()}`,
      name: cleanName,
      quantity: Math.max(1, Math.min(99, quantity || 1)),
      category: "Minha lista",
      addedToCart: false,
    }]);
  };

  const addAllSchoolListToCart = () => {
    let added = 0;
    const addedIds = new Set<string>();
    schoolList.forEach(item => {
      const term = item.name.trim().toLowerCase();
      const matchedProd = products.find(p => p.stock > 0 && (
        p.name.toLowerCase() === term ||
        p.name.toLowerCase().includes(term) ||
        term.includes(p.name.toLowerCase())
      ));
      if (matchedProd) {
        addToCart(matchedProd, Math.min(item.quantity, matchedProd.stock));
        added += 1;
        addedIds.add(item.id);
      }
    });
    setSchoolList(prev => prev.map(item => addedIds.has(item.id) ? { ...item, addedToCart: true } : item));
    addNotification(
      added > 0 ? "Lista adicionada ao carrinho" : "Nenhum item disponível",
      added > 0
        ? `${added} ${added === 1 ? "item da sua lista foi adicionado" : "itens da sua lista foram adicionados"} ao carrinho. Confira quantidades e estoque antes de finalizar.`
        : "Nenhum item da lista corresponde a um produto em estoque no catálogo agora."
    );
  };

  const toggleGiftListReservation = (id: string) => {
    setGiftList(prev =>
      prev.map(item => {
        if (item.id === id) {
          const isReserved = !!item.reservedBy;
          return {
            ...item,
            reservedBy: isReserved ? null : user.email
          };
        }
        return item;
      })
    );
  };

  const addGiftItem = (name: string, description: string) => {
    const item: GiftListItem = {
      id: `gift-${Date.now()}`,
      name,
      description,
      reservedBy: null
    };
    setGiftList(prev => [...prev, item]);
  };

  const updateUserProfile = (name: string, email: string, phone: string, addressText: string) => {
    // Endereços têm cadastro próprio (addAddress etc.); addressText legado
    // só atualiza a rua do primeiro endereço se vier preenchido.
    const updatedAddresses = addressText.trim()
      ? user.addresses.map((addr, i) => i === 0 ? { ...addr, street: addressText.trim() } : addr)
      : user.addresses;
    const updatedUser = {
      ...user,
      name,
      email,
      phone,
      addresses: updatedAddresses
    };

    // Update state instantly for fluid UX
    setUser(updatedUser);

    if (isLogged && user.id) {
      clientUpdateCustomerProfile(user.id, name, email, phone, updatedAddresses)
      .then(savedUser => {
        setUser(savedUser);
        addNotification("Perfil Sincronizado!", "Seus dados cadastrais foram salvos e sincronizados com o servidor oficial da Capitão Embalagens.");
      })
      .catch(err => {
        console.error("Erro ao sincronizar perfil com o backend:", err);
        addNotification("Perfil salvo só localmente", "Não foi possível sincronizar com o servidor; os dados ficaram apenas neste aparelho.");
      });
    } else {
      addNotification("Perfil Atualizado!", "Seus dados cadastrais foram salvos com sucesso.");
    }
  };

  // ---- Endereços de entrega ----
  // Fonte de verdade: customers.addresses (jsonb) via clientUpdateCustomerProfile.
  // Só atualiza a tela depois que o servidor confirma; erro sobe para a UI.
  const MAX_ADDRESSES = 10;

  const normalizeAddresses = (list: DeliveryAddress[]): DeliveryAddress[] => {
    if (list.length === 0) return [];
    const defaultIdx = list.findIndex(a => a.isDefault);
    const keep = defaultIdx >= 0 ? defaultIdx : 0;
    return list.map((a, i) => ({ ...a, isDefault: i === keep }));
  };

  const persistAddresses = async (next: DeliveryAddress[]): Promise<DeliveryAddress[]> => {
    if (!isLogged || !user.id) {
      throw new Error("Entre na sua conta para cadastrar um endereço de entrega.");
    }
    const normalized = normalizeAddresses(next);
    const savedUser = await clientUpdateCustomerProfile(
      user.id, user.name, user.email, user.phone, normalized
    );
    const savedAddresses = Array.isArray(savedUser.addresses) ? savedUser.addresses : normalized;
    setUser({ ...savedUser, addresses: savedAddresses });
    return savedAddresses;
  };

  const addAddress = async (data: Omit<DeliveryAddress, 'id'>): Promise<DeliveryAddress> => {
    if (user.addresses.length >= MAX_ADDRESSES) {
      throw new Error(`Você já tem ${MAX_ADDRESSES} endereços cadastrados. Exclua um para adicionar outro.`);
    }
    const newAddress: DeliveryAddress = {
      ...data,
      id: `addr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      isDefault: data.isDefault || user.addresses.length === 0,
    };
    const next = newAddress.isDefault
      ? [...user.addresses.map(a => ({ ...a, isDefault: false })), newAddress]
      : [...user.addresses, newAddress];
    const saved = await persistAddresses(next);
    addNotification("Endereço cadastrado!", "Seu endereço de entrega foi salvo na sua conta.");
    return saved.find(a => a.id === newAddress.id) || newAddress;
  };

  const updateAddress = async (
    id: string,
    data: Omit<DeliveryAddress, 'id'>
  ): Promise<DeliveryAddress> => {
    if (!user.addresses.some(a => a.id === id)) {
      throw new Error("Endereço não encontrado. Atualize a página e tente novamente.");
    }
    const next = user.addresses.map(a =>
      a.id === id
        ? { ...data, id }
        : data.isDefault
          ? { ...a, isDefault: false }
          : a
    );
    const saved = await persistAddresses(next);
    addNotification("Endereço atualizado!", "As alterações foram salvas na sua conta.");
    return saved.find(a => a.id === id) || { ...data, id };
  };

  const deleteAddress = async (id: string): Promise<void> => {
    const next = user.addresses.filter(a => a.id !== id);
    await persistAddresses(next);
    addNotification("Endereço excluído", "O endereço foi removido da sua conta.");
  };

  const setDefaultAddress = async (id: string): Promise<void> => {
    const next = user.addresses.map(a => ({ ...a, isDefault: a.id === id }));
    await persistAddresses(next);
    addNotification("Endereço principal definido", "Este será o endereço usado nas suas entregas.");
  };

  const loginCustomer = async (email: string, password: string): Promise<{ isAdmin: boolean; staffRole: StaffRole | null }> => {
    // Lança erro se Supabase não configurado ou credenciais inválidas:
    // nunca simula login. O onAuthStateChange preenche user/isAdmin.
    const session = await authSignIn(email, password);
    const [profile, role] = await Promise.all([
      fetchUserProfile(session.user),
      checkStaffRole(session.user.id),
    ]);
    setUser(profile);
    setStaffRole(role);
    setIsLogged(true);
    addNotification("Login efetuado com sucesso!", `Bem-vindo de volta${profile.name ? `, ${profile.name}` : ""}!`);
    return { isAdmin: role === 'admin', staffRole: role };
  };

  const registerCustomer = async (
    name: string,
    email: string,
    password: string,
    phone: string
  ): Promise<{ needsEmailConfirmation: boolean }> => {
    const { session, needsEmailConfirmation } = await authSignUp(name, email, password, phone);
    if (needsEmailConfirmation || !session) {
      addNotification(
        "Cadastro criado!",
        "Enviamos um e-mail de confirmação. Confirme sua conta para poder entrar."
      );
      return { needsEmailConfirmation: true };
    }
    const [profile, role] = await Promise.all([
      fetchUserProfile(session.user),
      checkStaffRole(session.user.id),
    ]);
    setUser(profile);
    setStaffRole(role);
    setIsLogged(true);
    addNotification("Cadastro realizado!", `Bem-vindo à Capitão Embalagens${profile.name ? `, ${profile.name}` : ""}!`);
    return { needsEmailConfirmation: false };
  };

  const logoutCustomer = async (): Promise<void> => {
    try {
      await authSignOut();
    } catch (err) {
      console.error("Erro ao encerrar sessão no Supabase:", err);
    }
    setIsLogged(false);
    setStaffRole(null);
    setUser(INITIAL_USER);
    setOrders([]);
    setCoupons([]);
    addNotification("Sessão Encerrada", "Volte sempre à Capitão Embalagens!");
  };

  const updateWhatsappSettings = (number: string, message: string) => {
    setWhatsappNumber(number);
    setWhatsappMessage(message);
    addNotification("Configurações do WhatsApp Salvas!", "As informações de contato foram atualizadas.");
  };

  return (
    <AppContext.Provider value={{
      products,
      cart,
      favorites,
      orders,
      coupons,
      user,
      notifications,
      chatMessages,
      chatTyping,
      chatAwaitingStore,
      schoolList,
      giftList,
      shippingBanner,
      holidayNotice,
      storeStatus,
      deliveryOptions,
      refreshStoreSettings,
      activeTheme,
      isAdmin,
      staffRole,
      isLogged,
      authConfigured: isSupabaseConfigured,
      authReady,
      
      addToCart,
      removeFromCart,
      updateCartQuantity,
      clearCart,
      toggleFavorite,
      placeOrder,
      refreshOrders,
      loadOrderDetail,
      addManualOrder,
      validateCoupon,
      updateOrderStatus,
      cancelOrder,
      assignOrderCourier,
      uploadPixReceipt,
      confirmPixPayment,
      addReview,
      addNotification,
      markNotificationsAsRead,
      sendChatMessage,
      refreshChatHistory,
      toggleTheme,
      
      addProduct,
      updateProduct,
      deleteProduct,
      addCoupon,
      toggleCouponStatus,
      deleteCoupon,
      
      toggleSchoolListItem,
      addSchoolListItem,
      addAllSchoolListToCart,
      toggleGiftListReservation,
      addGiftItem,
      updateUserProfile,
      addAddress,
      updateAddress,
      deleteAddress,
      setDefaultAddress,
      
      whatsappNumber,
      whatsappMessage,
      updateWhatsappSettings,

      loginCustomer,
      registerCustomer,
      logoutCustomer
    }}>
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used within an AppProvider');
  return context;
};
