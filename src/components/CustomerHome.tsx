import React, { useState, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import { Product, CATEGORIES } from '../types';
import { motion, AnimatePresence } from 'motion/react';
import { Star, Heart, ShoppingCart, MessageCircle, ArrowRight, ShieldCheck, Truck, Percent, Award, Sparkles, Backpack, Notebook, PenLine, Pencil, Eraser, Cog, Ruler, Folder, File, Files, Image, Palette, Paintbrush, Shapes, Monitor, Briefcase, Printer, Book, Gift, Lightbulb, Package, Zap, FolderOpen } from 'lucide-react';

interface CustomerHomeProps {
  onSelectProduct: (product: Product) => void;
  selectedCategory: string;
  onSelectCategory: (category: string) => void;
  searchTerm: string;
  onOpenChat: () => void;
  onOpenSchoolList: () => void;
}

export const CustomerHome: React.FC<CustomerHomeProps> = ({
  onSelectProduct,
  selectedCategory,
  onSelectCategory,
  searchTerm,
  onOpenChat,
  onOpenSchoolList
}) => {
  const { products, addToCart, favorites, toggleFavorite, whatsappNumber, whatsappMessage } = useApp();
  const [currentBanner, setCurrentBanner] = useState(0);

  const banners = [
    {
      id: 1,
      title: "Volta às Aulas Capitão!",
      subtitle: "Confira os produtos cadastrados, preços e estoque atualizados pela loja.",
      cta: "Ver produtos",
      color: "from-blue-600 to-blue-900",
      accent: "",
      badge: "Catálogo da loja",
      image: "https://images.unsplash.com/photo-1513542789411-b6a5d4f31634?w=800&auto=format&fit=crop&q=80"
    },
    {
      id: 2,
      title: "Clube Capitão Pontos",
      subtitle: "Compras na loja geram 5% de cashback no seu perfil para usar em compras futuras.",
      cta: "Entrar para o Clube",
      color: "from-yellow-600 to-amber-800",
      accent: "",
      badge: "Fidelidade",
      image: "https://images.unsplash.com/photo-1595515106969-1ce29566ff1c?w=800&auto=format&fit=crop&q=80"
    },
    {
      id: 3,
      title: "Papelaria e Embalagens",
      subtitle: "Retire sem custo de frete, peça entrega local ou transportadora no checkout.",
      cta: "Falar com atendimento",
      color: "from-teal-600 to-blue-950",
      accent: "",
      badge: "Entrega e retirada",
      image: "https://images.unsplash.com/photo-1513364776144-60967b0f800f?w=800&auto=format&fit=crop&q=80"
    }
  ];

  // Banner rotation effect
  useEffect(() => {
    const bannerTimer = setInterval(() => {
      setCurrentBanner(prev => (prev + 1) % banners.length);
    }, 6000);
    return () => clearInterval(bannerTimer);
  }, [banners.length]);

  // Filter products by category & search term
  const filteredProducts = products.filter(p => {
    const matchesCategory = selectedCategory === "Todos" || p.category === selectedCategory;
    const matchesSearch = p.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
                          p.brand.toLowerCase().includes(searchTerm.toLowerCase()) ||
                          p.category.toLowerCase().includes(searchTerm.toLowerCase()) ||
                          p.code.toLowerCase().includes(searchTerm.toLowerCase());
    return matchesCategory && matchesSearch;
  });

  // Extract deals of the day (items with a promoPrice)
  const dealsOfTheDay = products.filter(p => p.promoPrice !== undefined).slice(0, 4);

  // Ícones SVG das categorias (sem emoji: não quebra em nenhum aparelho)
  const getCategoryIcon = (cat: string) => {
    const cls = "w-4 h-4";
    switch(cat) {
      case "Material Escolar": return <Backpack className={cls} aria-hidden="true" />;
      case "Cadernos": return <Notebook className={cls} aria-hidden="true" />;
      case "Mochilas": return <Backpack className={cls} aria-hidden="true" />;
      case "Canetas": return <PenLine className={cls} aria-hidden="true" />;
      case "Lápis": return <Pencil className={cls} aria-hidden="true" />;
      case "Borrachas": return <Eraser className={cls} aria-hidden="true" />;
      case "Apontadores": return <Cog className={cls} aria-hidden="true" />;
      case "Réguas": return <Ruler className={cls} aria-hidden="true" />;
      case "Pastas": return <Folder className={cls} aria-hidden="true" />;
      case "Cartolinas": return <File className={cls} aria-hidden="true" />;
      case "Papel Sulfite": return <Files className={cls} aria-hidden="true" />;
      case "Papel Fotográfico": return <Image className={cls} aria-hidden="true" />;
      case "Tintas": return <Palette className={cls} aria-hidden="true" />;
      case "Pincéis": return <Paintbrush className={cls} aria-hidden="true" />;
      case "Artesanato": return <Shapes className={cls} aria-hidden="true" />;
      case "Informática": return <Monitor className={cls} aria-hidden="true" />;
      case "Escritório": return <Briefcase className={cls} aria-hidden="true" />;
      case "Impressão": return <Printer className={cls} aria-hidden="true" />;
      case "Encadernação": return <Book className={cls} aria-hidden="true" />;
      case "Plastificação": return <ShieldCheck className={cls} aria-hidden="true" />;
      case "Presentes": return <Gift className={cls} aria-hidden="true" />;
      case "Decoração": return <Lightbulb className={cls} aria-hidden="true" />;
      default: return <Package className={cls} aria-hidden="true" />;
    }
  };

  return (
    <div className="space-y-6 pb-20">
      {/* 1. Promotional Banner Slider */}
      <div className="relative rounded-2xl overflow-hidden shadow-lg border border-blue-100 dark:border-gray-800 h-56 sm:h-64 md:h-72 select-none bg-blue-900">
        <AnimatePresence mode="wait">
          {banners.map((banner, index) => {
            if (index !== currentBanner) return null;
            return (
              <motion.div
                key={banner.id}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.6 }}
                className={`absolute inset-0 bg-gradient-to-r ${banner.color} flex flex-col md:flex-row items-center justify-between p-6 md:p-8 gap-4`}
              >
                {/* Left Content */}
                <div className="flex-1 text-left space-y-2 md:space-y-3 z-10">
                  <span className="bg-amber-400 text-blue-950 font-black text-[10px] uppercase tracking-wider px-2.5 py-1 rounded-full shadow-xs">
                    {banner.badge}
                  </span>
                  <h2 className="text-xl sm:text-2xl md:text-3xl font-black text-white leading-tight">
                    {banner.title}
                  </h2>
                  <p className="text-xs sm:text-sm text-blue-100 max-w-md">
                    {banner.subtitle}
                  </p>
                  
                  <div className="pt-2 flex flex-wrap items-center gap-2 sm:gap-4">
                    <button 
                      onClick={banner.id === 1 ? onOpenSchoolList : onOpenChat}
                      className="bg-white hover:bg-amber-400 hover:text-blue-950 text-blue-900 font-bold text-xs px-4 py-2 rounded-xl shadow-md transition-all flex items-center gap-1 cursor-pointer"
                    >
                      {banner.cta}
                      <ArrowRight className="w-3 h-3" />
                    </button>
                    {banner.accent && (
                      <span className="text-[10px] font-mono text-amber-300 font-semibold border border-dashed border-amber-300/40 px-2 py-1 rounded-lg">
                        Cupom: <span className="font-extrabold">{banner.accent}</span>
                      </span>
                    )}
                  </div>
                </div>

                {/* Right Image */}
                <div className="hidden md:block w-1/3 h-full relative">
                  <img
                    src={banner.image}
                    alt={banner.title}
                    className="w-full h-full object-cover rounded-xl shadow-2xl mix-blend-screen opacity-90"
                    referrerPolicy="no-referrer"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/20 via-transparent to-transparent" />
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
        
        {/* Slider dots */}
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex gap-1.5 z-20">
          {banners.map((_, i) => (
            <button
              key={i}
              onClick={() => setCurrentBanner(i)}
              className={`w-1.5 h-1.5 rounded-full transition-all ${currentBanner === i ? 'bg-[#FBC02D] w-4' : 'bg-white/40'}`}
            />
          ))}
        </div>
      </div>

      {/* 2. Customer Trust Badges */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="flex items-center gap-2.5 p-3.5 bg-slate-50 dark:bg-gray-800 rounded-xl border border-slate-100 dark:border-gray-700/80 shadow-2xs">
          <Truck className="w-4 h-4 text-[#1565C0] dark:text-blue-400 shrink-0" />
          <div className="text-left">
            <h4 className="text-xs font-semibold text-gray-900 dark:text-white leading-tight">Retirada ou entrega</h4>
            <p className="text-[10px] text-gray-500 dark:text-gray-400 leading-none mt-0.5">Frete exibido no checkout</p>
          </div>
        </div>
        <div className="flex items-center gap-2.5 p-3.5 bg-slate-50 dark:bg-gray-800 rounded-xl border border-slate-100 dark:border-gray-700/80 shadow-2xs">
          <Award className="w-4 h-4 text-[#1565C0] dark:text-blue-400 shrink-0" />
          <div className="text-left">
            <h4 className="text-xs font-semibold text-gray-900 dark:text-white leading-tight">Capitão Cashback</h4>
            <p className="text-[10px] text-gray-500 dark:text-gray-400 leading-none mt-0.5">Ganhe 5% de volta</p>
          </div>
        </div>
        <div className="flex items-center gap-2.5 p-3.5 bg-slate-50 dark:bg-gray-800 rounded-xl border border-slate-100 dark:border-gray-700/80 shadow-2xs">
          <ShieldCheck className="w-4 h-4 text-[#1565C0] dark:text-blue-400 shrink-0" />
          <div className="text-left">
            <h4 className="text-xs font-semibold text-gray-900 dark:text-white leading-tight">Compra Segura</h4>
            <p className="text-[10px] text-gray-500 dark:text-gray-400 leading-none mt-0.5">Pedido acompanhado na conta</p>
          </div>
        </div>
        <div className="flex items-center gap-2.5 p-3.5 bg-slate-50 dark:bg-gray-800 rounded-xl border border-slate-100 dark:border-gray-700/80 shadow-2xs">
          <Percent className="w-4 h-4 text-[#1565C0] dark:text-blue-400 shrink-0" />
          <div className="text-left">
            <h4 className="text-xs font-semibold text-gray-900 dark:text-white leading-tight">Pagamento claro</h4>
            <p className="text-[10px] text-gray-500 dark:text-gray-400 leading-none mt-0.5">PIX quando disponível ou na entrega</p>
          </div>
        </div>
      </div>

      {/* 3. Horizontal Categories Navigation */}
      <section className="space-y-2.5">
        <div className="flex justify-between items-end">
          <h3 className="text-[10px] font-bold uppercase text-gray-400 dark:text-gray-500 tracking-wider">
            Explorar Categorias
          </h3>
          {selectedCategory !== "Todos" && (
            <button 
              onClick={() => onSelectCategory("Todos")}
              className="text-xs text-[#1565C0] dark:text-blue-400 font-semibold hover:underline"
            >
              Ver Tudo
            </button>
          )}
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1.5 scrollbar-thin select-none">
          <button
            onClick={() => onSelectCategory("Todos")}
            className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-all shrink-0 cursor-pointer border ${
              selectedCategory === "Todos"
                ? "bg-[#1565C0] text-white border-[#1565C0] shadow-xs"
                : "bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-slate-100 dark:border-gray-750 hover:border-gray-200"
            }`}
          >
            Ver Todos
          </button>
          {CATEGORIES.filter(cat => products.some(p => p.category === cat)).map(cat => (
            <button
              key={cat}
              onClick={() => onSelectCategory(cat)}
              className={`px-4 py-1.5 rounded-full text-xs font-semibold transition-all shrink-0 cursor-pointer border flex items-center gap-1.5 ${
                selectedCategory === cat
                  ? "bg-[#1565C0] text-white border-[#1565C0] shadow-xs"
                  : "bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-slate-100 dark:border-gray-750 hover:border-gray-200"
              }`}
            >
              <span>{getCategoryIcon(cat)}</span>
              <span>{cat}</span>
            </button>
          ))}
        </div>
      </section>

      {/* 4. Ofertas do Dia (Lightning Deals) */}
      {selectedCategory === "Todos" && !searchTerm && dealsOfTheDay.length > 0 && (
        <section className="bg-amber-400/10 dark:bg-amber-400/5 p-4 rounded-2xl border border-amber-300/40 dark:border-amber-400/10 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-amber-300/20 dark:border-amber-400/10 pb-2">
            <div className="flex items-center gap-2">
              <span className="p-1.5 bg-amber-400 text-blue-900 rounded-lg animate-bounce"><Zap className="w-5 h-5" aria-hidden="true" /></span>
              <div>
                <h3 className="text-base font-black text-gray-900 dark:text-white tracking-tight">
                  Produtos em promoção
                </h3>
                <p className="text-[10px] text-amber-700 dark:text-amber-400 font-semibold leading-tight">
                  Preço promocional cadastrado pela loja. Confira o estoque no produto.
                </p>
              </div>
            </div>
            
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {dealsOfTheDay.map(product => {
              const discount = product.promoPrice 
                ? Math.round(((product.price - product.promoPrice) / product.price) * 100) 
                : 0;
              return (
                <div 
                  key={product.id}
                  className="bg-white dark:bg-gray-800 rounded-2xl overflow-hidden shadow-xs border border-slate-100 dark:border-gray-700/80 hover:shadow-md transition-all flex flex-col group relative"
                >
                  {/* Discount Badge */}
                  <div className="absolute top-2.5 left-2.5 bg-red-600 text-white text-[9px] font-bold px-2 py-0.5 rounded-full z-10 shadow-xs flex items-center gap-0.5">
                    <span>-{discount}%</span>
                  </div>

                  {/* Favorite Toggle */}
                  <button 
                    onClick={(e) => { e.stopPropagation(); toggleFavorite(product.id); }}
                    aria-label={favorites.includes(product.id) ? `Remover ${product.name} dos favoritos` : `Favoritar ${product.name}`} className="absolute top-2 right-2 min-h-11 min-w-11 p-2.5 bg-white/95 dark:bg-gray-900/95 text-gray-600 hover:text-red-500 rounded-full z-10 transition-colors shadow-xs cursor-pointer"
                  >
                    <Heart className={`w-3.5 h-3.5 ${favorites.includes(product.id) ? 'fill-red-500 text-red-500' : ''}`} />
                  </button>

                  <div 
                    onClick={() => onSelectProduct(product)}
                    className="h-32 bg-gray-50 dark:bg-gray-700 relative cursor-pointer overflow-hidden"
                  >
                    <img
                      src={product.image}
                      alt={product.name}
                      className="w-full h-full object-cover group-hover:scale-102 transition-transform duration-300"
                      referrerPolicy="no-referrer"
                    />
                  </div>

                  <div className="p-3.5 flex-1 flex flex-col justify-between text-left">
                    <div>
                      <span className="text-[9px] font-semibold text-[#1565C0] dark:text-blue-400 uppercase tracking-wider">{product.brand}</span>
                      <h4 
                        onClick={() => onSelectProduct(product)}
                        className="text-xs font-bold text-gray-900 dark:text-white line-clamp-2 hover:text-[#1565C0] cursor-pointer min-h-8"
                      >
                        {product.name}
                      </h4>
                    </div>

                    <div className="mt-2.5 space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-bold text-red-600 dark:text-red-400">
                          R$ {product.promoPrice?.toFixed(2)}
                        </span>
                        <span className="text-[10px] text-gray-400 line-through">
                          R$ {product.price.toFixed(2)}
                        </span>
                      </div>
                      <p className="text-[9px] text-gray-500 dark:text-gray-400">{product.stock > 0 ? `${product.stock} em estoque` : 'Sem estoque no momento'}</p>
                      
                      <button
                        onClick={() => addToCart(product, 1)}
                        disabled={product.stock <= 0}
                        aria-label={product.stock > 0 ? `Adicionar ${product.name} ao carrinho` : `${product.name} sem estoque`}
                        className="w-full min-h-11 mt-2 bg-[#1565C0] hover:bg-[#1565C0]/90 disabled:bg-gray-300 disabled:text-gray-600 disabled:cursor-not-allowed text-white font-semibold py-2 rounded-xl text-xs flex items-center justify-center gap-1 cursor-pointer transition-all active:scale-95 shadow-xs"
                      >
                        <ShoppingCart className="w-3.5 h-3.5" />
                        {product.stock > 0 ? 'Adicionar' : 'Sem estoque'}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 5. Main Catalog Product Grid */}
      <section className="space-y-4">
        <div className="flex justify-between items-center text-left">
          <div>
            <h3 className="text-base font-black text-gray-900 dark:text-white tracking-tight flex items-center gap-1.5">
              <span>{selectedCategory === "Todos" ? "Produtos em Destaque" : selectedCategory}</span>
            </h3>
            <p className="text-[11px] text-gray-500 dark:text-gray-400 leading-tight">
              {filteredProducts.length} itens encontrados para você
            </p>
          </div>
        </div>

        {filteredProducts.length === 0 ? (
          <div className="text-center py-16 px-6 bg-white dark:bg-gray-800 rounded-2xl border border-slate-100 dark:border-gray-700">
            <Package className="w-12 h-12 mx-auto text-gray-300" aria-hidden="true" />
            {products.length === 0 ? (
              <>
                <h4 className="text-base font-black text-gray-800 dark:text-white mt-3">Nenhum produto cadastrado ainda — volte em breve</h4>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1.5 max-w-sm mx-auto">
                  Estamos preparando o catálogo com os produtos reais da loja. Assim que forem cadastrados, eles aparecem aqui para você comprar.
                </p>
              </>
            ) : (
              <>
                <h4 className="text-sm font-semibold text-gray-800 dark:text-white mt-2">Nenhum produto encontrado nesta categoria ou busca.</h4>
                <p className="text-xs text-gray-500 mt-1">Experimente buscar por marcas ou outras categorias!</p>
                <button
                  onClick={() => onSelectCategory("Todos")}
                  className="mt-4 bg-[#1565C0] hover:bg-[#1565C0]/90 text-white px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer shadow-xs transition-all"
                >
                  Ver Catálogo Completo
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
            {filteredProducts.map(product => {
              const isPromo = product.promoPrice !== undefined;
              return (
                <div 
                  key={product.id}
                  className="bg-white dark:bg-gray-800 rounded-2xl overflow-hidden shadow-xs hover:shadow-md border border-slate-100 dark:border-gray-700 hover:border-[#1565C0]/30 dark:hover:border-gray-600 transition-all flex flex-col justify-between text-left group relative"
                >
                  {/* Badges container */}
                  <div className="absolute top-2.5 left-2.5 flex flex-col gap-1 z-10">
                    {isPromo && (
                      <span className="bg-red-600 text-white text-[8px] font-bold px-2 py-0.5 rounded-full shadow-xs">
                        PROMO
                      </span>
                    )}
                    {product.stock > 0 && product.stock <= 5 && (
                      <span className="bg-[#FBC02D] text-slate-900 text-[8px] font-bold px-2 py-0.5 rounded-full shadow-xs">
                        SÓ {product.stock} EM ESTOQUE
                      </span>
                    )}
                  </div>

                  {/* Heart favorite toggle */}
                  <button 
                    onClick={(e) => { e.stopPropagation(); toggleFavorite(product.id); }}
                    aria-label={favorites.includes(product.id) ? `Remover ${product.name} dos favoritos` : `Favoritar ${product.name}`} className="absolute top-2 right-2 min-h-11 min-w-11 p-2.5 bg-white/95 dark:bg-gray-900/95 text-gray-600 hover:text-red-500 rounded-full z-10 shadow-xs transition-colors cursor-pointer"
                  >
                    <Heart className={`w-3.5 h-3.5 ${favorites.includes(product.id) ? 'fill-red-500 text-red-500' : ''}`} />
                  </button>

                  {/* Product Image */}
                  <div 
                    onClick={() => onSelectProduct(product)}
                    className="h-36 sm:h-40 bg-gray-50 dark:bg-gray-700 relative cursor-pointer overflow-hidden"
                  >
                    <img
                      src={product.image}
                      alt={product.name}
                      className="w-full h-full object-cover group-hover:scale-102 transition-transform duration-300"
                      referrerPolicy="no-referrer"
                    />
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/20 to-transparent p-2 flex justify-between items-end">
                      <div className="bg-black/45 backdrop-blur-xs px-1.5 py-0.5 rounded text-[9px] text-[#FBC02D] font-extrabold flex items-center gap-0.5">
                        <Star className="w-2.5 h-2.5 fill-[#FBC02D] text-[#FBC02D]" />
                        <span>{product.reviews.length ? product.rating.toFixed(1) : "Novo"}</span>
                      </div>
                      <span className="text-[8px] font-mono text-white/80 bg-black/30 px-1 py-0.2 rounded">
                        Cod: {product.code}
                      </span>
                    </div>
                  </div>

                  {/* Body Content */}
                  <div className="p-3.5 flex-1 flex flex-col justify-between">
                    <div>
                      <span className="text-[9px] font-semibold text-[#1565C0] dark:text-blue-400 uppercase tracking-widest block mb-0.5">
                        {product.brand}
                      </span>
                      <h4 
                        onClick={() => onSelectProduct(product)}
                        className="text-xs sm:text-sm font-semibold text-gray-800 dark:text-gray-100 leading-tight hover:text-[#1565C0] cursor-pointer line-clamp-2 min-h-8 sm:min-h-10"
                      >
                        {product.name}
                      </h4>
                    </div>

                    <div className="mt-3.5 space-y-2">
                      <div className="text-left">
                        {isPromo ? (
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs sm:text-sm font-bold text-red-600 dark:text-red-400">
                              R$ {product.promoPrice?.toFixed(2)}
                            </span>
                            <span className="text-[10px] text-gray-400 line-through">
                              R$ {product.price.toFixed(2)}
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs sm:text-sm font-bold text-gray-850 dark:text-white">
                            R$ {product.price.toFixed(2)}
                          </span>
                        )}
                        <p className="text-[9px] text-gray-500 dark:text-gray-400">{product.stock > 0 ? `${product.stock} em estoque` : 'Sem estoque no momento'}</p>
                      </div>

                      {/* Add to Cart button */}
                      <button
                        onClick={() => addToCart(product, 1)}
                        disabled={product.stock <= 0}
                        aria-label={product.stock > 0 ? `Adicionar ${product.name} ao carrinho` : `${product.name} sem estoque`}
                        className="w-full min-h-11 bg-[#1565C0] hover:bg-[#1565C0]/90 disabled:bg-gray-300 disabled:text-gray-600 disabled:cursor-not-allowed text-white font-semibold py-2 rounded-xl text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow-xs hover:shadow-md"
                      >
                        <ShoppingCart className="w-3.5 h-3.5" />
                        {product.stock > 0 ? 'Adicionar' : 'Sem estoque'}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 6. Listas Especiais Promo Widget */}
      <section className="bg-[#1565C0] text-white rounded-2xl p-5 shadow-xs border border-blue-600/50 flex flex-col md:flex-row justify-between items-center gap-4 text-left">
        <div className="space-y-1.5 max-w-md">
          <span className="bg-[#FBC02D] text-slate-900 text-[9px] font-bold tracking-widest px-2.5 py-1 rounded-full uppercase">
            Monte sua lista
          </span>
          <h3 className="text-base sm:text-lg font-semibold tracking-tight mt-1">
            Sua lista escolar
          </h3>
          <p className="text-xs text-blue-100 leading-relaxed">
            Anote os itens que você precisa e adicione ao carrinho os que estiverem disponíveis no catálogo. A loja ainda não publica listas oficiais de escolas.
          </p>
        </div>
        <button 
          onClick={onOpenSchoolList}
          className="bg-[#FBC02D] hover:bg-[#FBC02D]/90 text-slate-900 font-semibold text-xs px-5 py-3 rounded-xl shadow-xs cursor-pointer shrink-0 transition-all flex items-center gap-1.5"
        >
          <Sparkles className="w-4 h-4" />
          Montar minha lista
        </button>
      </section>

      {/* 7. Floating WhatsApp Assist Widget */}
      <div className="fixed bottom-16 right-4 z-40 flex flex-col gap-2">
        {/* Playful Capivara tip bubble */}
        <div className="hidden sm:block max-w-xs bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-200 p-3 rounded-xl shadow-xl border border-slate-100 dark:border-gray-700 text-[10px] leading-snug font-medium select-none text-left relative">
          <div className="font-semibold text-[#1565C0] dark:text-blue-400">Capitão Dica de Hoje:</div>
          Confira preço e estoque no produto. No checkout, o PIX aparece somente quando estiver disponível.
          <div className="absolute -bottom-1 right-5 w-2 h-2 bg-white dark:bg-gray-800 border-r border-b border-slate-100 dark:border-gray-700 rotate-45" />
        </div>
        
        {/* Floating buttons */}
        <div className="flex gap-2 justify-end">
          {whatsappNumber.replace(/\D/g, '').length >= 12 && (
          <a
            href={`https://wa.me/${whatsappNumber.replace(/\D/g, '')}?text=${encodeURIComponent(whatsappMessage)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="bg-[#25D366] hover:bg-[#20ba5a] text-white p-3.5 rounded-full shadow-2xl transition-transform hover:scale-105 active:scale-95 flex items-center justify-center relative cursor-pointer"
            title="Fale no WhatsApp"
          >
            <MessageCircle className="w-5 h-5 fill-white" />
            <span className="absolute -top-1 -right-1 bg-red-500 text-[8px] font-bold text-white px-1 rounded-full animate-bounce">
              ON
            </span>
          </a>
          )}
        </div>
      </div>
    </div>
  );
};
