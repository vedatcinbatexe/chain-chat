// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {SwapDesk} from "../src/SwapDesk.sol";
import {TestToken} from "../src/TestToken.sol";

/// @dev A maker that cannot receive ETH, to show that a failed payout reverts the whole swap.
contract NoEth {
    function create(SwapDesk desk, address sellToken, uint256 sellAmount, uint256 buyAmount, uint64 expiry)
        external
        returns (uint256)
    {
        TestToken(sellToken).approve(address(desk), sellAmount);
        return desk.createOrder(sellToken, sellAmount, address(0), buyAmount, expiry);
    }
}

contract SwapDeskTest is Test {
    SwapDesk internal desk;
    TestToken internal usd;
    TestToken internal btc;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal constant ETH = address(0);
    uint64 internal expiry;

    event OrderCreated(
        uint256 indexed id,
        address indexed maker,
        address sellToken,
        uint256 sellAmount,
        address buyToken,
        uint256 buyAmount,
        uint64 expiry
    );
    event OrderFilled(
        uint256 indexed id,
        address indexed maker,
        address indexed taker,
        uint256 sellAmount,
        uint256 buyAmount,
        uint256 sellRemaining
    );
    event OrderCancelled(uint256 indexed id, address indexed maker, uint256 refunded);

    function setUp() public {
        vm.warp(1_767_225_600); // 2026-01-01
        expiry = uint64(block.timestamp + 1 hours);

        desk = new SwapDesk();
        usd = new TestToken(address(this), "Test USD", "tUSD");
        btc = new TestToken(address(this), "Test Bitcoin", "tBTC");
        usd.mint(alice, 1000 ether);
        btc.mint(bob, 10 ether);
        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
    }

    /// @dev alice offers 100 tUSD for 1 tBTC.
    function _aliceOffersUsdForBtc() internal returns (uint256 id) {
        vm.startPrank(alice);
        usd.approve(address(desk), 100 ether);
        id = desk.createOrder(address(usd), 100 ether, address(btc), 1 ether, expiry);
        vm.stopPrank();
    }

    // ---- create ----

    function test_createOrder_locksTheOfferedTokenAndEmits() public {
        vm.startPrank(alice);
        usd.approve(address(desk), 100 ether);
        vm.expectEmit(true, true, false, true, address(desk));
        emit OrderCreated(1, alice, address(usd), 100 ether, address(btc), 1 ether, expiry);
        uint256 id = desk.createOrder(address(usd), 100 ether, address(btc), 1 ether, expiry);
        vm.stopPrank();

        assertEq(id, 1);
        assertEq(desk.orderCount(), 1);
        assertEq(usd.balanceOf(address(desk)), 100 ether);
        assertEq(usd.balanceOf(alice), 900 ether);

        SwapDesk.Order memory order = desk.getOrder(id);
        assertEq(order.maker, alice);
        assertEq(order.taker, address(0));
        assertEq(order.sellToken, address(usd));
        assertEq(order.sellAmount, 100 ether);
        assertEq(order.buyToken, address(btc));
        assertEq(order.buyAmount, 1 ether);
        assertEq(order.expiry, expiry);
        assertEq(uint8(order.status), uint8(SwapDesk.Status.Open));
        assertEq(order.sellRemaining, 100 ether);
        assertEq(order.buyRemaining, 1 ether);
        assertEq(desk.VERSION(), 3);
        assertTrue(desk.isFillable(id));
    }

    function test_createOrder_rejectsBadInput() public {
        vm.startPrank(alice);
        usd.approve(address(desk), 100 ether);

        vm.expectRevert(SwapDesk.InvalidAmount.selector);
        desk.createOrder(address(usd), 0, address(btc), 1 ether, expiry);
        vm.expectRevert(SwapDesk.InvalidAmount.selector);
        desk.createOrder(address(usd), 100 ether, address(btc), 0, expiry);
        vm.expectRevert(SwapDesk.SameAsset.selector);
        desk.createOrder(address(usd), 100 ether, address(usd), 1 ether, expiry);
        vm.expectRevert(SwapDesk.InvalidExpiry.selector);
        desk.createOrder(address(usd), 100 ether, address(btc), 1 ether, uint64(block.timestamp));

        // A token order must not carry ETH, and an ETH order must carry exactly the offered amount.
        vm.expectRevert(abi.encodeWithSelector(SwapDesk.WrongValue.selector, 0, 1 ether));
        desk.createOrder{value: 1 ether}(address(usd), 100 ether, address(btc), 1 ether, expiry);
        vm.expectRevert(abi.encodeWithSelector(SwapDesk.WrongValue.selector, 2 ether, 1 ether));
        desk.createOrder{value: 1 ether}(ETH, 2 ether, address(btc), 1 ether, expiry);
        vm.stopPrank();
    }

    // ---- fill ----

    function test_fillOrder_swapsTokenForTokenAtomically() public {
        uint256 id = _aliceOffersUsdForBtc();

        vm.startPrank(bob);
        btc.approve(address(desk), 1 ether);
        vm.expectEmit(true, true, true, true, address(desk));
        emit OrderFilled(id, alice, bob, 100 ether, 1 ether, 0);
        desk.fillOrder(id, 100 ether);
        vm.stopPrank();

        assertEq(usd.balanceOf(bob), 100 ether);
        assertEq(btc.balanceOf(alice), 1 ether);
        assertEq(btc.balanceOf(bob), 9 ether);
        assertEq(usd.balanceOf(address(desk)), 0);

        SwapDesk.Order memory order = desk.getOrder(id);
        assertEq(order.taker, bob);
        assertEq(uint8(order.status), uint8(SwapDesk.Status.Filled));
        assertFalse(desk.isFillable(id));
    }

    function test_fillOrder_makerSellsEthForToken() public {
        vm.prank(alice);
        uint256 id = desk.createOrder{value: 2 ether}(ETH, 2 ether, address(btc), 1 ether, expiry);
        assertEq(address(desk).balance, 2 ether);

        vm.startPrank(bob);
        btc.approve(address(desk), 1 ether);
        desk.fillOrder(id, 2 ether);
        vm.stopPrank();

        assertEq(bob.balance, 12 ether);
        assertEq(btc.balanceOf(alice), 1 ether);
        assertEq(address(desk).balance, 0);
    }

    function test_fillOrder_makerSellsTokenForEth() public {
        vm.startPrank(alice);
        usd.approve(address(desk), 100 ether);
        uint256 id = desk.createOrder(address(usd), 100 ether, ETH, 3 ether, expiry);
        vm.stopPrank();

        vm.prank(bob);
        desk.fillOrder{value: 3 ether}(id, 100 ether);

        assertEq(alice.balance, 13 ether);
        assertEq(bob.balance, 7 ether);
        assertEq(usd.balanceOf(bob), 100 ether);
        assertEq(address(desk).balance, 0);
    }

    function test_fillOrder_requiresTheExactPayment() public {
        vm.startPrank(alice);
        usd.approve(address(desk), 100 ether);
        uint256 forEth = desk.createOrder(address(usd), 100 ether, ETH, 3 ether, expiry);
        vm.stopPrank();
        uint256 forBtc = _aliceOffersUsdForBtc();

        vm.startPrank(bob);
        vm.expectRevert(abi.encodeWithSelector(SwapDesk.WrongValue.selector, 3 ether, 1 ether));
        desk.fillOrder{value: 1 ether}(forEth, 100 ether);

        btc.approve(address(desk), 1 ether);
        vm.expectRevert(abi.encodeWithSelector(SwapDesk.WrongValue.selector, 0, 1 ether));
        desk.fillOrder{value: 1 ether}(forBtc, 100 ether);
        vm.stopPrank();
    }

    function test_fillOrder_failsWithoutFundsAndLeavesTheOrderOpen() public {
        uint256 id = _aliceOffersUsdForBtc();

        vm.startPrank(carol); // carol has no tBTC
        btc.approve(address(desk), 1 ether);
        vm.expectRevert();
        desk.fillOrder(id, 100 ether);
        vm.stopPrank();

        assertTrue(desk.isFillable(id));
        assertEq(usd.balanceOf(address(desk)), 100 ether);
    }

    function test_fillOrder_rejectsMakerExpiredAndClosedOrders() public {
        uint256 id = _aliceOffersUsdForBtc();

        vm.prank(alice);
        vm.expectRevert(SwapDesk.OwnOrder.selector);
        desk.fillOrder(id, 100 ether);

        vm.expectRevert(abi.encodeWithSelector(SwapDesk.UnknownOrder.selector, 99));
        desk.fillOrder(99, 1);

        vm.startPrank(bob);
        btc.approve(address(desk), 5 ether);
        desk.fillOrder(id, 100 ether);
        vm.expectRevert(abi.encodeWithSelector(SwapDesk.OrderNotOpen.selector, id));
        desk.fillOrder(id, 100 ether); // cannot be filled twice
        vm.stopPrank();

        uint256 late = _aliceOffersUsdForBtc();
        vm.warp(expiry + 1);
        assertFalse(desk.isFillable(late));
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(SwapDesk.OrderExpired.selector, late));
        desk.fillOrder(late, 100 ether);
    }

    function test_fillOrder_revertsEntirelyIfTheMakerCannotBePaid() public {
        NoEth maker = new NoEth();
        usd.mint(address(maker), 100 ether);
        uint256 id = maker.create(desk, address(usd), 100 ether, 1 ether, expiry);

        vm.prank(bob);
        vm.expectRevert(SwapDesk.EthTransferFailed.selector);
        desk.fillOrder{value: 1 ether}(id, 100 ether);

        // Nothing moved: bob keeps his ETH, the token is still locked.
        assertEq(bob.balance, 10 ether);
        assertEq(usd.balanceOf(address(desk)), 100 ether);
        assertTrue(desk.isFillable(id));
    }

    // ---- partial fills ----

    function test_fillOrder_partFillsAtTheMakersPrice() public {
        uint256 id = _aliceOffersUsdForBtc(); // 100 tUSD for 1 tBTC
        btc.mint(carol, 1 ether);

        vm.startPrank(bob);
        btc.approve(address(desk), 1 ether);
        assertEq(desk.quote(id, 40 ether), 0.4 ether);
        vm.expectEmit(true, true, true, true, address(desk));
        emit OrderFilled(id, alice, bob, 40 ether, 0.4 ether, 60 ether);
        desk.fillOrder(id, 40 ether);
        vm.stopPrank();

        SwapDesk.Order memory order = desk.getOrder(id);
        assertEq(uint8(order.status), uint8(SwapDesk.Status.Open));
        assertEq(order.sellRemaining, 60 ether);
        assertEq(order.buyRemaining, 0.6 ether);
        assertEq(order.taker, bob);
        assertTrue(desk.isFillable(id));
        assertEq(usd.balanceOf(bob), 40 ether);
        assertEq(btc.balanceOf(alice), 0.4 ether);

        // Another member takes the rest.
        vm.startPrank(carol);
        btc.approve(address(desk), 1 ether);
        desk.fillOrder(id, 60 ether);
        vm.stopPrank();

        order = desk.getOrder(id);
        assertEq(uint8(order.status), uint8(SwapDesk.Status.Filled));
        assertEq(order.sellRemaining, 0);
        assertEq(order.buyRemaining, 0);
        assertEq(order.taker, carol);
        assertEq(btc.balanceOf(alice), 1 ether);
        assertEq(usd.balanceOf(carol), 60 ether);
        assertEq(usd.balanceOf(address(desk)), 0);
    }

    function test_fillOrder_roundsUpForTheMakerAndNeverLeavesAFreeRemainder() public {
        // 3 units for 2 units: one unit costs 2/3, which rounds up to 1.
        vm.startPrank(alice);
        usd.approve(address(desk), 3);
        uint256 id = desk.createOrder(address(usd), 3, address(btc), 2, expiry);
        vm.stopPrank();

        vm.startPrank(bob);
        btc.approve(address(desk), 2);
        assertEq(desk.quote(id, 1), 1);
        desk.fillOrder(id, 1); // pays 1 for 1; 2 left, 1 owed

        // Buying 1 more would pay 1 and leave the last unit owing nothing: refused.
        vm.expectRevert(SwapDesk.RemainderTooSmall.selector);
        desk.quote(id, 1);
        vm.expectRevert(SwapDesk.RemainderTooSmall.selector);
        desk.fillOrder(id, 1);

        // Taking everything that is left pays exactly what is still owed.
        assertEq(desk.quote(id, 2), 1);
        desk.fillOrder(id, 2);
        vm.stopPrank();

        assertEq(btc.balanceOf(alice), 2); // exactly the asked total
        assertEq(usd.balanceOf(bob), 3);
    }

    function test_fillOrder_rejectsEmptyAndOversizedFills() public {
        uint256 id = _aliceOffersUsdForBtc();
        vm.startPrank(bob);
        btc.approve(address(desk), 1 ether);
        vm.expectRevert(SwapDesk.FillTooSmall.selector);
        desk.fillOrder(id, 0);
        vm.expectRevert(abi.encodeWithSelector(SwapDesk.FillTooLarge.selector, 100 ether));
        desk.fillOrder(id, 101 ether);
        desk.fillOrder(id, 30 ether);
        vm.expectRevert(abi.encodeWithSelector(SwapDesk.FillTooLarge.selector, 70 ether));
        desk.quote(id, 71 ether);
        vm.stopPrank();
    }

    function test_fillOrder_partFillPaidInEth() public {
        vm.startPrank(alice);
        usd.approve(address(desk), 100 ether);
        uint256 id = desk.createOrder(address(usd), 100 ether, ETH, 4 ether, expiry);
        vm.stopPrank();

        vm.startPrank(bob);
        vm.expectRevert(abi.encodeWithSelector(SwapDesk.WrongValue.selector, 1 ether, 4 ether));
        desk.fillOrder{value: 4 ether}(id, 25 ether); // a quarter costs a quarter of the price
        desk.fillOrder{value: 1 ether}(id, 25 ether);
        vm.stopPrank();

        assertEq(alice.balance, 11 ether);
        assertEq(usd.balanceOf(bob), 25 ether);
        assertEq(desk.getOrder(id).sellRemaining, 75 ether);
    }

    function testFuzz_fillsAlwaysPayTheMakerTheFullPrice(uint256 sellAmount, uint256 buyAmount, uint256 firstFill)
        public
    {
        sellAmount = bound(sellAmount, 1, 1_000 ether);
        buyAmount = bound(buyAmount, 1, 10 ether);
        firstFill = bound(firstFill, 1, sellAmount);

        usd.mint(alice, sellAmount);
        vm.startPrank(alice);
        usd.approve(address(desk), sellAmount);
        uint256 id = desk.createOrder(address(usd), sellAmount, address(btc), buyAmount, expiry);
        vm.stopPrank();

        vm.startPrank(bob);
        btc.approve(address(desk), type(uint256).max);
        uint256 makerBefore = btc.balanceOf(alice);
        // A first fill if the contract allows it, then the rest.
        try desk.quote(id, firstFill) returns (uint256 price) {
            assertGe(price * sellAmount, firstFill * buyAmount); // never below the maker's price
            desk.fillOrder(id, firstFill);
        } catch {}
        uint256 rest = desk.getOrder(id).sellRemaining;
        if (rest > 0) desk.fillOrder(id, rest);
        vm.stopPrank();

        assertEq(btc.balanceOf(alice) - makerBefore, buyAmount); // the maker got exactly what was asked
        assertEq(usd.balanceOf(bob), sellAmount);
        assertEq(usd.balanceOf(address(desk)), 0);
        assertEq(uint8(desk.getOrder(id).status), uint8(SwapDesk.Status.Filled));
    }

    // ---- batch fills (market orders) ----

    /// @dev `maker` offers `sellAmount` tUSD for `buyAmount` tBTC.
    function _offerUsd(address maker, uint256 sellAmount, uint256 buyAmount) internal returns (uint256 id) {
        usd.mint(maker, sellAmount);
        vm.startPrank(maker);
        usd.approve(address(desk), sellAmount);
        id = desk.createOrder(address(usd), sellAmount, address(btc), buyAmount, expiry);
        vm.stopPrank();
    }

    function test_fillOrders_takesSeveralOrdersAtomically() public {
        uint256 cheap = _offerUsd(alice, 100 ether, 1 ether); // 100 tUSD per tBTC
        uint256 dear = _offerUsd(carol, 100 ether, 2 ether); // 50 tUSD per tBTC

        uint256[] memory ids = new uint256[](2);
        uint256[] memory amounts = new uint256[](2);
        (ids[0], ids[1]) = (cheap, dear);
        (amounts[0], amounts[1]) = (100 ether, 50 ether); // all of the first, half of the second

        vm.startPrank(bob);
        btc.approve(address(desk), 2 ether);
        (uint256 paid, uint256 received) = desk.fillOrders(ids, amounts, 2 ether);
        vm.stopPrank();

        assertEq(paid, 2 ether); // 1 + 1 tBTC
        assertEq(received, 150 ether);
        assertEq(usd.balanceOf(bob), 150 ether);
        assertEq(btc.balanceOf(alice), 1 ether);
        assertEq(btc.balanceOf(carol), 1 ether);
        assertEq(uint8(desk.getOrder(cheap).status), uint8(SwapDesk.Status.Filled));
        assertEq(desk.getOrder(dear).sellRemaining, 50 ether);
        assertEq(desk.getOrder(dear).taker, bob);
    }

    function test_fillOrders_enforcesThePriceLimitAndOnePair() public {
        uint256 a = _offerUsd(alice, 100 ether, 1 ether);
        uint256 b = _offerUsd(carol, 100 ether, 2 ether);
        uint256[] memory ids = new uint256[](2);
        uint256[] memory amounts = new uint256[](2);
        (ids[0], ids[1]) = (a, b);
        (amounts[0], amounts[1]) = (100 ether, 100 ether);

        vm.startPrank(bob);
        btc.approve(address(desk), 10 ether);
        vm.expectRevert(abi.encodeWithSelector(SwapDesk.PriceAboveLimit.selector, 3 ether, 2.5 ether));
        desk.fillOrders(ids, amounts, 2.5 ether);

        // An order of another pair cannot be mixed in.
        vm.stopPrank();
        vm.prank(alice);
        uint256 eth = desk.createOrder{value: 1 ether}(ETH, 1 ether, address(btc), 1 ether, expiry);
        ids[1] = eth;
        amounts[1] = 1 ether;
        vm.prank(bob);
        vm.expectRevert(SwapDesk.MixedPairs.selector);
        desk.fillOrders(ids, amounts, 10 ether);

        vm.expectRevert(SwapDesk.EmptyBatch.selector);
        desk.fillOrders(new uint256[](0), new uint256[](0), 1);
        // Nothing moved.
        assertEq(desk.getOrder(a).sellRemaining, 100 ether);
    }

    function test_fillOrders_revertsEntirelyIfOneLegFails() public {
        uint256 a = _offerUsd(alice, 100 ether, 1 ether);
        uint256 own = _offerUsd(bob, 100 ether, 1 ether);
        uint256[] memory ids = new uint256[](2);
        uint256[] memory amounts = new uint256[](2);
        (ids[0], ids[1]) = (a, own);
        (amounts[0], amounts[1]) = (100 ether, 100 ether);

        vm.startPrank(bob);
        btc.approve(address(desk), 2 ether);
        vm.expectRevert(SwapDesk.OwnOrder.selector);
        desk.fillOrders(ids, amounts, 2 ether);
        vm.stopPrank();
        assertEq(desk.getOrder(a).sellRemaining, 100 ether);
        assertEq(btc.balanceOf(bob), 10 ether);
    }

    function test_fillOrders_paysInEthAndRefundsTheRest() public {
        vm.startPrank(alice);
        usd.approve(address(desk), 200 ether);
        uint256 a = desk.createOrder(address(usd), 100 ether, ETH, 1 ether, expiry);
        uint256 b = desk.createOrder(address(usd), 100 ether, ETH, 2 ether, expiry);
        vm.stopPrank();
        uint256[] memory ids = new uint256[](2);
        uint256[] memory amounts = new uint256[](2);
        (ids[0], ids[1]) = (a, b);
        (amounts[0], amounts[1]) = (100 ether, 50 ether);

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(SwapDesk.WrongValue.selector, 2 ether, 1.5 ether));
        desk.fillOrders{value: 1.5 ether}(ids, amounts, 3 ether);

        vm.prank(bob);
        desk.fillOrders{value: 3 ether}(ids, amounts, 3 ether); // needs 2, gets 1 back
        assertEq(bob.balance, 8 ether);
        assertEq(alice.balance, 12 ether);
        assertEq(usd.balanceOf(bob), 150 ether);
        assertEq(address(desk).balance, 0);

        // A token payment must not carry ETH.
        uint256 c = _offerUsd(carol, 10 ether, 1 ether);
        uint256[] memory one = new uint256[](1);
        one[0] = c;
        uint256[] memory oneAmount = new uint256[](1);
        oneAmount[0] = 10 ether;
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(SwapDesk.WrongValue.selector, 0, 1));
        desk.fillOrders{value: 1}(one, oneAmount, 1 ether);
    }

    // ---- cancel ----

    function test_cancelOrder_afterAPartialFillReturnsTheRest() public {
        uint256 id = _aliceOffersUsdForBtc();
        vm.startPrank(bob);
        btc.approve(address(desk), 1 ether);
        desk.fillOrder(id, 25 ether);
        vm.stopPrank();

        vm.expectEmit(true, true, false, true, address(desk));
        emit OrderCancelled(id, alice, 75 ether);
        vm.prank(alice);
        desk.cancelOrder(id);

        assertEq(usd.balanceOf(alice), 975 ether); // 900 + the 75 that were left
        assertEq(btc.balanceOf(alice), 0.25 ether);
        assertEq(usd.balanceOf(address(desk)), 0);
        assertEq(desk.getOrder(id).sellRemaining, 0);
    }

    function test_cancelOrder_returnsTheLockedAsset() public {
        uint256 id = _aliceOffersUsdForBtc();

        vm.prank(bob);
        vm.expectRevert(SwapDesk.NotMaker.selector);
        desk.cancelOrder(id);

        vm.expectEmit(true, true, false, true, address(desk));
        emit OrderCancelled(id, alice, 100 ether);
        vm.prank(alice);
        desk.cancelOrder(id);

        assertEq(usd.balanceOf(alice), 1000 ether);
        assertEq(uint8(desk.getOrder(id).status), uint8(SwapDesk.Status.Cancelled));

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SwapDesk.OrderNotOpen.selector, id));
        desk.cancelOrder(id);
    }

    function test_cancelOrder_worksAfterExpiryAndForEth() public {
        vm.prank(alice);
        uint256 id = desk.createOrder{value: 2 ether}(ETH, 2 ether, address(btc), 1 ether, expiry);
        assertEq(alice.balance, 8 ether);

        vm.warp(expiry + 1 days);
        vm.prank(alice);
        desk.cancelOrder(id);
        assertEq(alice.balance, 10 ether);
    }

    function test_getOrder_revertsForUnknownOrder() public {
        vm.expectRevert(abi.encodeWithSelector(SwapDesk.UnknownOrder.selector, 1));
        desk.getOrder(1);
        assertFalse(desk.isFillable(1));
        vm.expectRevert(abi.encodeWithSelector(SwapDesk.UnknownOrder.selector, 1));
        desk.cancelOrder(1);
    }
}
